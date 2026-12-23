import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Printed on stdout and stderr by every fake call; it must never travel further. */
export const FAKE_AGY_EMAIL = 'synthetic.account@example.test';

/** What one subcommand does. `usage`, `login` and `version` are scripted apart. */
export interface FakeAgyStep {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exit?: number;
  /** Stay alive this long before exiting. */
  readonly delayMs?: number;
  /** Write this many extra bytes on stdout. */
  readonly flood?: number;
  /** Start a child that shares the process group and the output pipes. */
  readonly spawnChild?: boolean;
  /** Put that child in a process group of its own; the test has to end it. */
  readonly detachChild?: boolean;
  readonly ignoreSigterm?: boolean;
}

export interface FakeAgyCall {
  readonly pid: number;
  readonly childPid: number | null;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface FakeAgy {
  /** Directory holding only the fake `agy`, for a test `PATH`. */
  readonly bin: string;
  script(steps: {
    readonly usage?: FakeAgyStep;
    readonly login?: FakeAgyStep;
    readonly version?: FakeAgyStep;
  }): void;
  calls(): FakeAgyCall[];
  cleanup(): void;
}

// The adapter hands its child a minimal environment, so the fake cannot be
// scripted through variables: it reads its steps from, and logs its calls to,
// the directory it lives in.
const SOURCE = `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(2);
const name = args.includes('usage') ? 'usage' : args.includes('login') ? 'login' : 'version';
const step = JSON.parse(readFileSync(join(__dirname, 'steps.json'), 'utf8'))[name] ?? {};
if (step.ignoreSigterm) process.on('SIGTERM', () => {});
const child = step.spawnChild
  ? spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
      stdio: 'inherit',
      detached: step.detachChild === true,
    })
  : null;
if (child) child.unref();
// macOS adds this one to every process by itself.
const { __CF_USER_TEXT_ENCODING: _, ...env } = process.env;
appendFileSync(
  join(__dirname, 'calls.jsonl'),
  JSON.stringify({ pid: process.pid, childPid: child?.pid ?? null, args, cwd: process.cwd(), env }) + '\\n',
);
process.exitCode = step.exit ?? 0;
if (step.stdout) process.stdout.write(step.stdout);
if (step.stderr) process.stderr.write(step.stderr);
if (step.flood) process.stdout.write('x'.repeat(step.flood));
if (step.delayMs) setTimeout(() => {}, step.delayMs);
`;

/** A scriptable `agy` executable in its own directory. */
export function createFakeAgy(): FakeAgy {
  const bin = mkdtempSync(join(tmpdir(), 'aud-fake-agy-'));
  const callsPath = join(bin, 'calls.jsonl');
  writeFileSync(join(bin, 'agy'), SOURCE);
  chmodSync(join(bin, 'agy'), 0o755);
  writeFileSync(join(bin, 'steps.json'), '{}');
  return {
    bin,
    script: (steps) => writeFileSync(join(bin, 'steps.json'), JSON.stringify(steps)),
    calls: () =>
      existsSync(callsPath)
        ? readFileSync(callsPath, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as FakeAgyCall)
        : [],
    cleanup: () => rmSync(bin, { recursive: true, force: true }),
  };
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
