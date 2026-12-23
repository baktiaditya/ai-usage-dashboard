/**
 * Antigravity from a fake `agy` on PATH to the API response: the real collector,
 * adapter, database, and routes. Every fake call prints a synthetic account
 * address on both streams, and no test here may find it anywhere else.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// `server-only` throws outside a React Server bundle.
vi.mock('server-only', () => ({}));

import { GET as getHistory } from '@/app/api/history/route';
import { GET as getOverview } from '@/app/api/overview/route';
import { POST as refresh } from '@/app/api/providers/[provider]/refresh/route';
import { runCollectorCli } from '@/lib/collector/cli';
import { resetConfigCache } from '@/lib/config';
import { closeSharedDb } from '@/lib/db/client';
import type { QuotaHistoryResult } from '@/lib/queries/history';
import type { Overview, ProviderCard } from '@/lib/queries/overview';
import { db } from '@/lib/server/db';
import { refreshLimiter } from '@/lib/server/security';
import { FAKE_AGY_EMAIL, createFakeAgy } from '../helpers/fake-agy';
import type { FakeAgy, FakeAgyStep } from '../helpers/fake-agy';
import { fixtureText } from '../helpers/fixtures';

const ORIGIN = 'http://127.0.0.1:3839';
const USAGE = { stdout: fixtureText('antigravity', 'valid'), stderr: FAKE_AGY_EMAIL };
const VERSION = { stdout: `agy 1.2.3 (${FAKE_AGY_EMAIL})\n`, stderr: FAKE_AGY_EMAIL };
const FAILED = { stdout: FAKE_AGY_EMAIL, stderr: `Error: ${FAKE_AGY_EMAIL}`, exit: 1 };

let agy: FakeAgy;
let dir: string;
let dataDir: string;
/** Everything the process wrote to stdout and stderr, which is where logs go. */
let written: string[];

beforeEach(() => {
  agy = createFakeAgy();
  dir = mkdtempSync(join(tmpdir(), 'aud-antigravity-'));
  dataDir = join(dir, 'data');
  mkdirSync(dataDir, { mode: 0o700 });
  vi.stubEnv('PATH', agy.bin);
  vi.stubEnv('AUD_DATA_DIR', dataDir);
  vi.stubEnv('AUD_PORT', '3839');
  vi.stubEnv('AUD_LOG_LEVEL', 'debug');
  vi.stubEnv('AUD_REFRESH_ENABLED', '1');
  resetConfigCache();
  closeSharedDb();
  refreshLimiter.reset();
  written = [];
  for (const stream of [process.stdout, process.stderr]) {
    vi.spyOn(stream, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
  }
});

afterEach(() => {
  closeSharedDb();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetConfigCache();
  agy.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

async function refreshCard(): Promise<{ card: ProviderCard; body: string }> {
  const request = new NextRequest(`${ORIGIN}/api/providers/antigravity/refresh`, {
    method: 'POST',
    headers: { origin: ORIGIN },
  });
  const res = await refresh(request, { params: Promise.resolve({ provider: 'antigravity' }) });
  const body = await res.text();
  return { card: (JSON.parse(body) as { card: ProviderCard }).card, body };
}

function filesUnder(root: string): string[] {
  return readdirSync(root).flatMap((name) => {
    const path = join(root, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

const snapshots = () =>
  db().$client.prepare('SELECT COUNT(*) FROM provider_snapshots').pluck().get();

describe('Antigravity through the collector', () => {
  it('stores both groups and renders a healthy card', async () => {
    agy.script({ usage: USAGE, version: VERSION });
    const { card } = await refreshCard();

    expect(card).toMatchObject({
      status: 'healthy',
      kind: 'quota',
      usageAllowed: null,
      sourceVersion: 'antigravity-cli/1.2.3',
      freshnessBudgetMs: 15 * 60_000,
    });
    expect(
      card.windows.map((w) => [
        w.bucketId,
        w.windowKind,
        w.label,
        w.usedPercent.toFixed(1),
        w.resetsAt,
      ]),
    ).toEqual([
      ['gemini', 'weekly', '7 day', '42.0', '2099-01-08T03:00:00.000Z'],
      ['gemini', '5h', '5 hour', '75.0', '2099-01-03T15:30:00.000Z'],
      ['3p', 'weekly', '7 day', '12.5', '2099-01-09T00:00:00.000Z'],
      ['3p', '5h', '5 hour', '50.0', '2099-01-03T14:00:00.000Z'],
    ]);
  });

  it('names the group of every history series, an unknown one by its key', async () => {
    agy.script({
      usage: { stdout: fixtureText('antigravity', 'third-group') },
      version: VERSION,
    });
    await refreshCard();
    const res = await getHistory(
      new NextRequest(`${ORIGIN}/api/history?provider=antigravity&range=today`),
    );
    const { series } = (await res.json()) as QuotaHistoryResult;
    expect(series.map((s) => s.label)).toEqual([
      '7 day · Gemini',
      '5 hour · Gemini',
      '7 day · Claude and GPT',
      '5 hour · Claude and GPT',
      '7 day · example',
      '5 hour · example',
    ]);
  });

  it('is unavailable, not broken, without agy on PATH', async () => {
    vi.stubEnv('PATH', dir);
    const { card } = await refreshCard();
    expect(card.status).toBe('unavailable');
    expect(card.diagnostics.errorCode).toBe('cli_not_found');
  });

  it.each<[string, FakeAgyStep, string, string]>([
    [
      'signed out',
      { ...FAILED, stderr: `not signed in; ${FAKE_AGY_EMAIL}` },
      'unavailable',
      'not_configured',
    ],
    ['signed in', { ...FAILED, exit: 0 }, 'error', 'upstream_error'],
    [
      'offline with a valid sign-in',
      { ...FAILED, stderr: `could not verify saved credentials: ${FAKE_AGY_EMAIL}` },
      'error',
      'network_error',
    ],
  ])('after a failed usage call while %s', async (_label, login, status, code) => {
    agy.script({ usage: FAILED, login });
    const { card } = await refreshCard();
    expect(card.status).toBe(status);
    expect(card.diagnostics.errorCode).toBe(code);
    // Only a missing sign-in is something `agy login` can fix.
    if (code === 'not_configured') {
      expect(card.diagnostics.hint).toMatch(/agy login.*system keyring/);
      expect(card.diagnostics.hint).not.toContain('Settings');
    } else {
      expect(card.diagnostics.hint).not.toContain('agy login');
    }
    expect(snapshots()).toBe(0);
  });

  it('stores no snapshot for a payload it does not recognise', async () => {
    agy.script({ usage: { stdout: `{"status":"SUCCESS","for":"${FAKE_AGY_EMAIL}"}` } });
    const { card } = await refreshCard();
    expect(card.status).toBe('error');
    expect(card.diagnostics.errorCode).toBe('schema_mismatch');
    expect(snapshots()).toBe(0);
  });
});

describe('the account address', () => {
  it('reaches no file, log line, or API response, whatever the outcome', async () => {
    const outcomes: Parameters<FakeAgy['script']>[0][] = [
      { usage: USAGE, version: VERSION },
      { usage: { ...USAGE, stdout: `not json ${FAKE_AGY_EMAIL}` } },
      { usage: { stdout: `{"status":"${FAKE_AGY_EMAIL}"}` } },
      { usage: FAILED, login: { ...FAILED, exit: 0 } },
      { usage: FAILED, login: { ...FAILED, stderr: `not signed in; ${FAKE_AGY_EMAIL}` } },
      { usage: FAILED, login: FAILED },
      { usage: { ...USAGE, flood: 300_000 } },
    ];
    const responses: string[] = [];
    for (const steps of outcomes) {
      agy.script(steps);
      refreshLimiter.reset();
      responses.push((await refreshCard()).body);
      await runCollectorCli({ argv: ['--manual', '--provider=antigravity'] });
    }
    const overview = await (await getOverview()).text();
    responses.push(overview);
    const history = await getHistory(
      new NextRequest(`${ORIGIN}/api/history?provider=antigravity&range=7d`),
    );
    expect(history.status).toBe(200);
    responses.push(await history.text());

    // Each run was recorded and logged, so the searches below have something to find.
    const cards = (JSON.parse(overview) as Overview).cards;
    expect(cards.find((c) => c.provider === 'antigravity')?.windows).toHaveLength(4);
    expect(written.join('')).toContain('schema_mismatch');
    expect(agy.calls().length).toBeGreaterThan(outcomes.length * 2);

    db().$client.pragma('wal_checkpoint(TRUNCATE)');
    const files = filesUnder(dataDir);
    expect(files.some((f) => f.endsWith('usage.db'))).toBe(true);
    for (const file of files) {
      expect(readFileSync(file).includes(FAKE_AGY_EMAIL), file).toBe(false);
    }
    expect(written.join('')).not.toContain(FAKE_AGY_EMAIL);
    expect(responses.join('\n')).not.toContain(FAKE_AGY_EMAIL);
  });
});
