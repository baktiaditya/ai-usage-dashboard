/**
 * Antigravity adapter — quota as reported by the Antigravity CLI, `agy`.
 *
 * Contract observed 2026-12-23 with `agy usage --json`. The JSON has no
 * documented schema or stability promise. See docs/discovery/m0-discovery.md.
 *
 * What this deliberately does *not* do: read the keyring entry, a token file,
 * or a database of Antigravity's, or change its settings. Authentication stays
 * inside the CLI.
 *
 * Three habits of the CLI shape how it is run, and hold for every call here:
 *   - It starts every MCP server the user configured. A separate, empty `HOME`
 *     holds no such configuration, and the sign-in is still found because it
 *     lives in the OS keyring.
 *   - It updates itself in the background unless told not to.
 *   - It writes the account email to its log file, and `login --status` prints
 *     it. The log goes to /dev/null, and nothing the CLI prints is ever stored,
 *     logged, or put in an error message.
 */
import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import { chmodSync, mkdirSync } from 'node:fs';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import { CollectionError } from '../errors';
import type { ProviderAdapter, QuotaSnapshot, QuotaWindow } from '../domain';
import { nowIso } from '../time';

export const ANTIGRAVITY_SCHEMA_VERSION = 1;

const SOURCE = 'antigravity-cli';

/** The source's window names. Any other name is drift, not a new window. */
const WINDOW_MINUTES: ReadonlyMap<string, number> = new Map([
  ['5h', 300],
  ['weekly', 10080],
]);

/**
 * A group key becomes a threshold key, a test id, and the label of an unknown
 * group, so it is held to the characters `AUD_THRESHOLDS` accepts.
 */
const GROUP_KEY = /^[A-Za-z0-9_.-]{1,64}$/;

const usageSchema = z
  .object({
    status: z.literal('SUCCESS'),
    command: z
      .object({
        data: z
          .object({
            groups: z
              .array(
                z
                  .object({
                    buckets: z
                      .array(
                        z
                          .object({
                            id: z.string(),
                            window: z.string(),
                            remaining_fraction: z.number().min(0).max(1),
                            reset_time: z.unknown(),
                          })
                          .loose(),
                      )
                      .min(1),
                  })
                  .loose(),
              )
              .min(1),
          })
          .loose(),
      })
      .loose(),
  })
  .loose();

/** Messages name the field and never quote its value: it is raw CLI output. */
function mismatch(what: string): CollectionError {
  return new CollectionError('schema_mismatch', `agy usage: ${what}`);
}

/** With its offset: without one, `Date.parse` would assume this machine's zone. */
const RESET_TIME = /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/;

function parseResetTime(value: unknown): string | null {
  if (typeof value !== 'string' || !RESET_TIME.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

export function normalizeAntigravityUsage(
  raw: unknown,
  sourceVersion: string,
  observedAt: string = nowIso(),
): QuotaSnapshot {
  const parsed = usageSchema.safeParse(raw);
  if (!parsed.success) {
    throw mismatch(
      `missing or invalid fields: ${parsed.error.issues
        .map((i) => i.path.join('.') || '(root)')
        .slice(0, 5)
        .join(', ')}`,
    );
  }

  const windows: QuotaWindow[] = [];
  const seen = new Set<string>();
  for (const bucket of parsed.data.command.data.groups.flatMap((g) => g.buckets)) {
    const minutes = WINDOW_MINUTES.get(bucket.window);
    if (minutes === undefined) throw mismatch('a bucket has an unknown window');

    const suffix = `-${bucket.window}`;
    const group = bucket.id.endsWith(suffix) ? bucket.id.slice(0, -suffix.length) : '';
    if (!GROUP_KEY.test(group)) throw mismatch('a bucket id is not "<group>-<window>"');

    if (seen.has(bucket.id)) throw mismatch('a group reports the same window twice');
    seen.add(bucket.id);

    // An unused window has not started, so it has no reset: the source either
    // omits the time or sends one that moves with every call.
    const unused = bucket.remaining_fraction === 1;
    const resetsAt = unused ? null : parseResetTime(bucket.reset_time);
    if (!unused && resetsAt === null) throw mismatch('a used window has no valid reset time');

    windows.push({
      bucketId: group,
      windowKind: bucket.window,
      usedPercent: (1 - bucket.remaining_fraction) * 100,
      windowDurationMinutes: minutes,
      resetsAt,
    });
  }

  return {
    kind: 'quota',
    provider: 'antigravity',
    observedAt,
    collectedAt: nowIso(),
    sourceVersion,
    schemaVersion: ANTIGRAVITY_SCHEMA_VERSION,
    // The source reports neither.
    usageAllowed: null,
    limitReachedCode: null,
    sourceEventId: null,
    windows,
  };
}

// ---------------------------------------------------------------------------
// The child process
// ---------------------------------------------------------------------------

/** Far above a real answer (about 1 KiB), far below what could hurt. */
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024;

/**
 * Everything the CLI may inherit. The real `HOME` and the `XDG_*_HOME`
 * directories are left out on purpose: they lead back to the user's own
 * Antigravity configuration.
 */
const PASSED_VARIABLES = [
  'PATH',
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_CTYPE',
  'LC_MESSAGES',
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
] as const;

type Environment = Readonly<Record<string, string | undefined>>;

export interface AntigravityAdapterOptions {
  /** The separate `HOME`, kept between runs. */
  readonly homeDir: string;
  /** Where the passed variables are read from; the process environment by default. */
  readonly env?: Environment;
  /** One budget for every call of a collection. */
  readonly timeoutMs?: number;
  /** Bound on one call's stdout and stderr together. */
  readonly maxOutputBytes?: number;
}

interface CallContext {
  readonly homeDir: string;
  readonly env: Environment;
  readonly maxOutputBytes: number;
  readonly signal: AbortSignal;
}

interface AgyExit {
  /** `null` when a signal ended the process. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function childEnv(homeDir: string, source: Environment): Record<string, string> {
  const env: Record<string, string> = { HOME: homeDir, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
  for (const name of PASSED_VARIABLES) {
    const value = source[name];
    if (value) env[name] = value;
  }
  return env;
}

/**
 * Kill the CLI and everything it started. It leads its own process group, so
 * one signal reaches them all. SIGKILL, not SIGTERM: the collector may exit
 * right after an abort, which would leave nobody to escalate, and the CLI holds
 * nothing here but a disposable `HOME`.
 */
function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // The whole group is already gone.
  }
}

/**
 * Run one `agy` call to its end. Settles only once the process is reaped and
 * its group killed, on every path. Rejects with `timeout`, `cli_not_found`, or
 * `process_failed`; an exit code of any value resolves.
 */
function runAgy(args: readonly string[], context: CallContext): Promise<AgyExit> {
  return new Promise((resolve, reject) => {
    const { signal, homeDir, maxOutputBytes } = context;
    const timedOut = () => new CollectionError('timeout', 'agy used up the collection budget');
    if (signal.aborted) {
      reject(timedOut());
      return;
    }

    let child: ChildProcessByStdio<null, Readable, Readable>;
    try {
      child = spawn('agy', ['--log-file', '/dev/null', ...args], {
        // Not the caller's directory: the CLI reads workspace settings there.
        cwd: homeDir,
        env: childEnv(homeDir, context.env) as NodeJS.ProcessEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        // Its own group, so one signal reaches its children too. The cost: Ctrl-C on
        // a manual collect, or launchd stopping the job, does not reach it, and it
        // then runs to its own end. systemd stops the whole cgroup.
        detached: true,
      });
    } catch {
      reject(new CollectionError('process_failed', 'agy could not be started'));
      return;
    }

    let failure: CollectionError | null = null;
    const stop = (reason: CollectionError) => {
      failure ??= reason;
      // Once the CLI is reaped, `exit` has killed its group and the id may be reused.
      if (child.exitCode === null && child.signalCode === null) killGroup(child.pid);
      // A process that left the group could still hold the pipes open.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const onAbort = () => stop(timedOut());
    signal.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err: NodeJS.ErrnoException) => {
      signal.removeEventListener('abort', onAbort);
      reject(
        err.code === 'ENOENT'
          ? new CollectionError('cli_not_found', 'agy was not found on PATH')
          : new CollectionError('process_failed', 'agy could not be started'),
      );
    });
    // Out of file descriptors, Node returns a child without streams and reports
    // the failure through `error` alone.
    if ((child.stdout as Readable | undefined) === undefined) return;

    let size = 0;
    const collect = (stream: Readable): Buffer[] => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxOutputBytes) {
          stop(new CollectionError('process_failed', 'agy printed more than the output bound'));
          return;
        }
        chunks.push(chunk);
      });
      return chunks;
    };
    const stdout = collect(child.stdout);
    const stderr = collect(child.stderr);

    // Children that outlive the CLI would keep the pipes, and `close`, waiting.
    child.on('exit', () => killGroup(child.pid));
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (failure) {
        reject(failure);
        return;
      }
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });
}

/**
 * Say why `usage` failed. Exit 1 of `login --status` means signed out or
 * offline, and only stderr tells them apart. This is the only place that reads
 * message text, and it asks for the signed-out sentence: a reworded CLI then
 * reads as an error, never as signed out.
 */
async function diagnoseFailedUsage(context: CallContext): Promise<CollectionError> {
  const login = await runAgy(['login', '--status'], context);
  if (login.code === 0) {
    return new CollectionError('upstream_error', 'agy is signed in but could not read the quota');
  }
  if (login.code === 1 && login.stderr.includes('not signed in')) {
    return new CollectionError('not_configured', 'agy is not signed in');
  }
  return new CollectionError('network_error', 'agy could not verify its sign-in');
}

/** Diagnostic only, so nothing but the shared budget may cost the quota. */
async function readSourceVersion(context: CallContext): Promise<string> {
  try {
    const result = await runAgy(['--version'], context);
    const version = result.code === 0 ? /\b\d+\.\d+\.\d+\b/.exec(result.stdout)?.[0] : undefined;
    return `${SOURCE}/${version ?? 'unknown'}`;
  } catch (err) {
    if (err instanceof CollectionError && err.code === 'timeout') throw err;
    return `${SOURCE}/unknown`;
  }
}

function prepareHome(homeDir: string): void {
  try {
    mkdirSync(homeDir, { recursive: true, mode: 0o700 });
    chmodSync(homeDir, 0o700);
  } catch {
    throw new CollectionError('io_error', "agy's separate HOME could not be created");
  }
}

async function collectUsage(context: CallContext): Promise<QuotaSnapshot> {
  prepareHome(context.homeDir);

  const usage = await runAgy(['usage', '--json'], context);
  const observedAt = nowIso();
  if (usage.code !== 0) throw await diagnoseFailedUsage(context);

  let raw: unknown;
  try {
    raw = JSON.parse(usage.stdout);
  } catch {
    throw mismatch('the output is not JSON');
  }
  // Validated before the version is asked for: drift needs no second call.
  const snapshot = normalizeAntigravityUsage(raw, `${SOURCE}/unknown`, observedAt);
  return { ...snapshot, sourceVersion: await readSourceVersion(context) };
}

export function createAntigravityAdapter(
  options: AntigravityAdapterOptions,
): ProviderAdapter<QuotaSnapshot> {
  const timeoutMs = options.timeoutMs ?? 20_000;

  return {
    provider: 'antigravity',
    schemaVersion: ANTIGRAVITY_SCHEMA_VERSION,
    timeoutMs,
    async collect(signal: AbortSignal): Promise<QuotaSnapshot> {
      const budget = new AbortController();
      const endBudget = () => budget.abort();
      const timer = setTimeout(endBudget, timeoutMs);
      signal.addEventListener('abort', endBudget, { once: true });
      if (signal.aborted) endBudget();

      const context: CallContext = {
        homeDir: options.homeDir,
        env: options.env ?? process.env,
        maxOutputBytes: options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
        signal: budget.signal,
      };
      try {
        return await collectUsage(context);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', endBudget);
      }
    },
  };
}
