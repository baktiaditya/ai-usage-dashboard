import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const COLLECTOR = 'ai-usage-dashboard-collector.service';

let dir: string;
let checkout: string;
let bin: string;

/** A stand-in checkout, so a render never touches this one's systemd/generated. */
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aud-install-systemd-'));
  checkout = join(dir, 'checkout');
  bin = join(dir, 'bin');
  for (const path of [bin, join(checkout, 'scripts'), join(checkout, 'systemd')]) {
    mkdirSync(path, { recursive: true });
  }
  for (const name of ['install-systemd.sh', 'render-systemd-units.ts']) {
    copyFileSync(join(ROOT, 'scripts', name), join(checkout, 'scripts', name));
  }
  for (const name of readdirSync(join(ROOT, 'systemd')).filter((n) => n.endsWith('.template'))) {
    copyFileSync(join(ROOT, 'systemd', name), join(checkout, 'systemd', name));
  }
  for (const name of ['node_modules', 'src', 'package.json', 'tsconfig.json']) {
    symlinkSync(join(ROOT, name), join(checkout, name));
  }
  symlinkSync(process.execPath, join(bin, 'node'));
  cli(bin, 'codex');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function cli(target: string, name: string): void {
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
}

/** The default run: render only, install nothing. */
function render(path: string) {
  const r = spawnSync('/usr/bin/bash', [join(checkout, 'scripts', 'install-systemd.sh')], {
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      HOME: dir,
      PATH: path,
      AUD_DATA_DIR: join(dir, 'data'),
      AUD_ENV_FILE: join(dir, 'none.env'),
    },
    timeout: 60_000,
  });
  const unit = readFileSync(join(checkout, 'systemd', 'generated', COLLECTOR), 'utf8');
  return { ...r, path: /PATH=([^"\n]+)/.exec(unit)?.[1]?.split(':') ?? [] };
}

// The script is for the managed platform; macOS has install-launchd.sh.
describe.skipIf(process.platform !== 'linux')('install-systemd.sh and the Antigravity CLI', () => {
  it('bakes the agy directory into the unit PATH, beside codex', () => {
    const agyDir = join(dir, 'agy-bin');
    cli(agyDir, 'agy');
    const r = render(`${bin}:${agyDir}:/usr/bin:/bin`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.path).toEqual([bin, agyDir, '/usr/local/bin', '/usr/bin', '/bin']);
  });

  // The script needs the system directories, so a machine with agy there cannot run this case.
  const systemAgy = existsSync('/usr/bin/agy') || existsSync('/bin/agy');
  it.skipIf(systemAgy)('warns and still renders without agy', () => {
    const r = render(`${bin}:/usr/bin:/bin`);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toContain('warning: agy not found on PATH');
    expect(r.path).toEqual([bin, '/usr/local/bin', '/usr/bin', '/bin']);
  });
});
