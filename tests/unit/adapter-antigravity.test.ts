import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAntigravityAdapter,
  normalizeAntigravityUsage,
  type AntigravityAdapterOptions,
} from '@/lib/adapters/antigravity';
import type { CollectionError } from '@/lib/errors';
import { FAKE_AGY_EMAIL, createFakeAgy, isAlive } from '../helpers/fake-agy';
import type { FakeAgy } from '../helpers/fake-agy';
import { fixtureJson, fixtureText } from '../helpers/fixtures';

/** Set by a test to answer `spawn` itself; every other call starts a real process. */
const spawnStub = vi.hoisted(() => ({ next: null as (() => unknown) | null }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) =>
      spawnStub.next ? spawnStub.next() : actual.spawn(...args),
  };
});

const OBSERVED = '2099-01-03T12:00:00.000Z';
const normalize = (raw: unknown) =>
  normalizeAntigravityUsage(raw, 'antigravity-cli/1.2.3', OBSERVED);

interface Bucket {
  id?: unknown;
  window?: unknown;
  remaining_fraction?: unknown;
  reset_time?: unknown;
}
interface Payload {
  status: unknown;
  command: { data: { groups: { name: string; buckets: Bucket[] }[] } };
}

/** The valid payload with one change applied. */
function altered(change: (payload: Payload) => void): unknown {
  const payload = fixtureJson('antigravity', 'valid') as Payload;
  change(payload);
  return payload;
}

function codeOf(raw: unknown): string {
  try {
    normalize(raw);
  } catch (err) {
    return (err as CollectionError).code;
  }
  return 'accepted';
}

describe('normalizeAntigravityUsage', () => {
  it('stores each group window under its group key and the source window name', () => {
    const snapshot = normalize(fixtureJson('antigravity', 'valid'));

    expect(snapshot).toMatchObject({
      kind: 'quota',
      provider: 'antigravity',
      observedAt: OBSERVED,
      sourceVersion: 'antigravity-cli/1.2.3',
      schemaVersion: 1,
      usageAllowed: null,
      limitReachedCode: null,
      sourceEventId: null,
    });
    expect(snapshot.windows.map((w) => ({ ...w, usedPercent: +w.usedPercent.toFixed(6) }))).toEqual(
      [
        {
          bucketId: 'gemini',
          windowKind: 'weekly',
          usedPercent: 42,
          windowDurationMinutes: 10080,
          resetsAt: '2099-01-08T03:00:00.000Z',
        },
        {
          bucketId: 'gemini',
          windowKind: '5h',
          usedPercent: 75,
          windowDurationMinutes: 300,
          resetsAt: '2099-01-03T15:30:00.000Z',
        },
        {
          bucketId: '3p',
          windowKind: 'weekly',
          usedPercent: 12.5,
          windowDurationMinutes: 10080,
          resetsAt: '2099-01-09T00:00:00.000Z',
        },
        {
          bucketId: '3p',
          windowKind: '5h',
          usedPercent: 50,
          windowDurationMinutes: 300,
          resetsAt: '2099-01-03T14:00:00.000Z',
        },
      ],
    );
  });

  it('stores no reset time for a window at 100% remaining, sent or not', () => {
    const windows = normalize(fixtureJson('antigravity', 'unused')).windows;
    expect(windows.map((w) => [w.bucketId, w.windowKind, w.usedPercent, w.resetsAt])).toEqual([
      ['gemini', 'weekly', expect.closeTo(42, 6), '2099-01-08T03:00:00.000Z'],
      // The source sent a rolling reset here, five hours after the call.
      ['gemini', '5h', 0, null],
      ['3p', 'weekly', 0, null],
      ['3p', '5h', 0, null],
    ]);
  });

  it.each(['2099-01-08T03:00:00Z', '2099-01-08T03:00:00.000Z', '2099-01-08T10:00:00+07:00'])(
    'reads the reset time %s by its offset',
    (resetTime) => {
      const raw = altered((p) => (p.command.data.groups[0]!.buckets[0]!.reset_time = resetTime));
      expect(normalize(raw).windows[0]?.resetsAt).toBe('2099-01-08T03:00:00.000Z');
    },
  );

  it('accepts a third well-formed group', () => {
    const windows = normalize(fixtureJson('antigravity', 'third-group')).windows;
    expect(windows).toHaveLength(6);
    expect(windows.at(-1)).toMatchObject({ bucketId: 'example', windowKind: '5h' });
  });

  it.each<[string, unknown]>([
    ['a status other than SUCCESS', altered((p) => (p.status = 'ERROR'))],
    ['no command data', { status: 'SUCCESS' }],
    ['no groups', altered((p) => (p.command.data.groups = []))],
    ['a group with no buckets', altered((p) => (p.command.data.groups[1]!.buckets = []))],
    [
      'an unknown window',
      altered((p) => {
        p.command.data.groups[0]!.buckets[0] = {
          id: 'gemini-monthly',
          window: 'monthly',
          remaining_fraction: 0.5,
          reset_time: '2099-01-08T03:00:00Z',
        };
      }),
    ],
    [
      'an id without its window suffix',
      altered((p) => (p.command.data.groups[0]!.buckets[0]!.id = 'gemini')),
    ],
    [
      'an id that is only its window suffix',
      altered((p) => (p.command.data.groups[0]!.buckets[0]!.id = '-weekly')),
    ],
    [
      'a group key no threshold could name',
      altered((p) => (p.command.data.groups[0]!.buckets[0]!.id = 'a b@example.test-weekly')),
    ],
    [
      'a duplicate group and window',
      altered((p) => (p.command.data.groups[1]!.buckets[1]!.id = 'gemini-5h')),
    ],
    [
      'a missing fraction',
      altered((p) => delete p.command.data.groups[0]!.buckets[0]!.remaining_fraction),
    ],
    [
      'a fraction above 1',
      altered((p) => (p.command.data.groups[0]!.buckets[0]!.remaining_fraction = 1.01)),
    ],
    [
      'a negative fraction',
      altered((p) => (p.command.data.groups[0]!.buckets[0]!.remaining_fraction = -0.01)),
    ],
    [
      'a used window without a reset time',
      altered((p) => delete p.command.data.groups[0]!.buckets[0]!.reset_time),
    ],
    [
      'a used window with an invalid reset time',
      altered((p) => (p.command.data.groups[0]!.buckets[0]!.reset_time = 'next Monday')),
    ],
    [
      'a used window with a reset time that has no offset',
      altered((p) => (p.command.data.groups[0]!.buckets[0]!.reset_time = '2099-01-08T03:00:00')),
    ],
  ])('refuses %s as schema_mismatch', (_label, raw) => {
    expect(codeOf(raw)).toBe('schema_mismatch');
  });
});

describe('the agy process', () => {
  let agy: FakeAgy;
  let dir: string;
  let homeDir: string;

  const VALID = { stdout: fixtureText('antigravity', 'valid'), stderr: FAKE_AGY_EMAIL };
  const VERSION = { stdout: 'agy 1.2.3\n' };
  const SIGNED_OUT = {
    stdout: FAKE_AGY_EMAIL,
    stderr: `not signed in; run agy login (${FAKE_AGY_EMAIL})`,
    exit: 1,
  };

  beforeEach(() => {
    agy = createFakeAgy();
    dir = mkdtempSync(join(tmpdir(), 'aud-agy-'));
    homeDir = join(dir, 'agy-home');
  });
  afterEach(() => {
    spawnStub.next = null;
    vi.restoreAllMocks();
    agy.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  function adapter(options: Partial<AntigravityAdapterOptions> = {}) {
    return createAntigravityAdapter({ homeDir, env: { PATH: agy.bin }, ...options });
  }

  async function failureOf(options: Partial<AntigravityAdapterOptions> = {}) {
    const err = await adapter(options)
      .collect(new AbortController().signal)
      .then(
        () => {
          throw new Error('the collection succeeded');
        },
        (e: CollectionError) => e,
      );
    expect(`${err.message}\n${err.stack}`).not.toContain(FAKE_AGY_EMAIL);
    return err.code;
  }

  /** Every process the fake started, itself and its children. */
  function started(): number[] {
    return agy.calls().flatMap((c) => (c.childPid === null ? [c.pid] : [c.pid, c.childPid]));
  }

  /** An orphan stays visible until init reaps it, hence the short wait. */
  async function expectAllGone(count: number): Promise<void> {
    const pids = started();
    expect(pids).toHaveLength(count);
    await vi.waitFor(() => expect(pids.filter(isAlive)).toEqual([]), { timeout: 2000 });
  }

  it('reads usage, then the version', async () => {
    agy.script({ usage: VALID, version: VERSION });
    const snapshot = await adapter().collect(new AbortController().signal);

    expect(snapshot.windows).toHaveLength(4);
    expect(snapshot.sourceVersion).toBe('antigravity-cli/1.2.3');
    expect(agy.calls().map((c) => c.args)).toEqual([
      ['--log-file', '/dev/null', 'usage', '--json'],
      ['--log-file', '/dev/null', '--version'],
    ]);
  });

  it('gives every call the separate HOME and the minimal environment', async () => {
    agy.script({ usage: { exit: 1 }, login: SIGNED_OUT });
    const env = {
      PATH: agy.bin,
      HOME: '/home/real-user',
      XDG_CONFIG_HOME: '/home/real-user/.config',
      DEEPSEEK_API_KEY: 'sk-fake-never-passed',
      LC_ALL: 'C.UTF-8',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
      XDG_RUNTIME_DIR: '/run/user/1000',
      HTTPS_PROXY: 'http://127.0.0.1:9',
      SSL_CERT_FILE: '/etc/ssl/example.pem',
    };
    await failureOf({ env });
    agy.script({ usage: VALID, version: VERSION });
    await adapter({ env }).collect(new AbortController().signal);

    const calls = agy.calls();
    expect(calls.map((c) => c.args.slice(2))).toEqual([
      ['usage', '--json'],
      ['login', '--status'],
      ['usage', '--json'],
      ['--version'],
    ]);
    for (const call of calls) {
      expect(call.args.slice(0, 2)).toEqual(['--log-file', '/dev/null']);
      expect(call.cwd).toBe(realpathSync(homeDir));
      expect(call.env).toEqual({
        HOME: homeDir,
        AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
        PATH: agy.bin,
        LC_ALL: 'C.UTF-8',
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
        XDG_RUNTIME_DIR: '/run/user/1000',
        HTTPS_PROXY: 'http://127.0.0.1:9',
        SSL_CERT_FILE: '/etc/ssl/example.pem',
      });
    }
  });

  it('keeps the separate HOME private and reuses it, for overlapping runs too', async () => {
    agy.script({ usage: { ...VALID, delayMs: 150 }, version: VERSION });
    mkdirSync(homeDir, { mode: 0o755 });
    writeFileSync(join(homeDir, 'kept'), '');

    const runs = await Promise.all(
      [adapter(), adapter()].map((a) => a.collect(new AbortController().signal)),
    );

    expect(runs.map((r) => r.windows.length)).toEqual([4, 4]);
    expect(statSync(homeDir).mode & 0o777).toBe(0o700);
    expect(statSync(join(homeDir, 'kept')).isFile()).toBe(true);
  });

  it('reports a HOME it cannot create as io_error', async () => {
    writeFileSync(join(dir, 'file'), '');
    expect(await failureOf({ homeDir: join(dir, 'file', 'agy-home') })).toBe('io_error');
  });

  it('tells a missing CLI from one that cannot start', async () => {
    expect(await failureOf({ env: { PATH: dir } })).toBe('cli_not_found');
    writeFileSync(join(dir, 'agy'), '#!/bin/sh\n', { mode: 0o644 });
    expect(await failureOf({ env: { PATH: dir } })).toBe('process_failed');
  });

  it('reports a CLI that gets no file descriptors as process_failed', async () => {
    // What Node does on EMFILE: no streams, no pid, and `error` on the next tick.
    const child = new EventEmitter();
    let listeners = 0;
    spawnStub.next = () => {
      process.nextTick(() => {
        listeners = child.listenerCount('error');
        if (listeners > 0) child.emit('error', Object.assign(new Error('x'), { code: 'EMFILE' }));
      });
      return child;
    };
    expect(await failureOf()).toBe('process_failed');
    // Without a listener, `error` is an uncaught exception that ends the process.
    expect(listeners).toBe(1);
  });

  it.each([
    ['signed out', SIGNED_OUT, 'not_configured'],
    ['signed in', { stdout: FAKE_AGY_EMAIL, exit: 0 }, 'upstream_error'],
    [
      'unable to verify the sign-in',
      { stderr: 'could not verify saved credentials: dial tcp', exit: 1 },
      'network_error',
    ],
    ['silent about why', { exit: 1 }, 'network_error'],
    ['saying so on stdout only', { stdout: 'not signed in', exit: 1 }, 'network_error'],
    ['saying so with another exit code', { stderr: 'not signed in', exit: 2 }, 'network_error'],
  ] as const)('after a failed usage call, reads %s as its own code', async (_l, login, code) => {
    agy.script({ usage: { ...SIGNED_OUT }, login });
    expect(await failureOf()).toBe(code);
  });

  it('does not ask about the sign-in when usage exits 0 with output it cannot read', async () => {
    for (const stdout of [`oops ${FAKE_AGY_EMAIL}`, '', '{"status":"ERROR"}']) {
      agy.script({ usage: { stdout }, login: SIGNED_OUT });
      expect(await failureOf()).toBe('schema_mismatch');
    }
    expect(agy.calls().map((c) => c.args[2])).toEqual(['usage', 'usage', 'usage']);
  });

  it('refuses output over the bound from usage and from login --status', async () => {
    agy.script({ usage: { flood: 5000, spawnChild: true, delayMs: 30_000 } });
    expect(await failureOf({ maxOutputBytes: 4000 })).toBe('process_failed');
    agy.script({ usage: { exit: 1 }, login: { ...SIGNED_OUT, flood: 5000 } });
    expect(await failureOf({ maxOutputBytes: 4000 })).toBe('process_failed');
    agy.script({ usage: { exit: 1 }, login: { exit: 1, stderr: 'x'.repeat(5000) } });
    expect(await failureOf({ maxOutputBytes: 4000 })).toBe('process_failed');
    await expectAllGone(6);
  });

  it.each([
    ['fails', { stdout: 'agy 1.2.3', exit: 1 }],
    ['prints no version', { stdout: `built for ${FAKE_AGY_EMAIL}` }],
    ['prints too much', { stdout: 'agy 1.2.3', flood: 100_000 }],
  ])('keeps the quota when agy --version %s', async (_label, version) => {
    agy.script({ usage: VALID, version });
    const snapshot = await adapter({ maxOutputBytes: 50_000 }).collect(
      new AbortController().signal,
    );
    expect(snapshot.windows).toHaveLength(4);
    expect(snapshot.sourceVersion).toBe('antigravity-cli/unknown');
  });

  it.each([
    ['usage', { usage: { delayMs: 30_000 } }, 1],
    ['login --status', { usage: { exit: 1 }, login: { delayMs: 30_000 } }, 2],
    ['--version', { usage: VALID, version: { delayMs: 30_000 } }, 2],
  ])('ends as timeout when %s uses up the shared budget', async (_label, steps, calls) => {
    agy.script(steps);
    expect(await failureOf({ timeoutMs: 1500 })).toBe('timeout');
    await expectAllGone(calls);
  });

  it('shares one budget across the calls instead of giving each its own', async () => {
    agy.script({ usage: { ...VALID, delayMs: 500 }, version: { ...VERSION, delayMs: 500 } });
    expect(await failureOf({ timeoutMs: 800 })).toBe('timeout');
  });

  it('leaves no process behind after success or failure', async () => {
    agy.script({
      usage: { ...VALID, spawnChild: true },
      version: { ...VERSION, spawnChild: true },
    });
    await adapter().collect(new AbortController().signal);
    await expectAllGone(4);

    agy.script({ usage: { exit: 1, spawnChild: true }, login: SIGNED_OUT });
    expect(await failureOf()).toBe('not_configured');
    await expectAllGone(7);
  });

  it('kills the CLI and its children on abort, even when SIGTERM is ignored', async () => {
    agy.script({ usage: { delayMs: 30_000, spawnChild: true, ignoreSigterm: true } });
    const controller = new AbortController();
    const result = adapter()
      .collect(controller.signal)
      .catch((e: CollectionError) => e.code);
    await vi.waitFor(() => expect(agy.calls()).toHaveLength(1), { timeout: 5000 });
    expect(started().every(isAlive)).toBe(true);

    controller.abort();

    expect(await result).toBe('timeout');
    await expectAllGone(2);
  });

  it('signals the group once when the budget ends after the CLI is gone', async () => {
    // A helper outside the group keeps the pipes, so `close` waits for the budget.
    agy.script({ usage: { ...VALID, spawnChild: true, detachChild: true } });
    const kill = vi.spyOn(process, 'kill');
    try {
      expect(await failureOf({ timeoutMs: 1500 })).toBe('timeout');
      const [call] = agy.calls();
      expect(isAlive(call!.childPid!)).toBe(true);
      expect(kill.mock.calls.filter(([pid]) => pid === -call!.pid)).toEqual([
        [-call!.pid, 'SIGKILL'],
      ]);
    } finally {
      for (const { childPid } of agy.calls()) if (childPid) process.kill(childPid, 'SIGKILL');
    }
  });

  it('starts nothing when the run was already aborted', async () => {
    await expect(adapter().collect(AbortSignal.abort())).rejects.toMatchObject({
      code: 'timeout',
    });
    expect(agy.calls()).toEqual([]);
  });
});
