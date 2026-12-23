---
type: Backlog Brief
title: Add Antigravity quota
---

# Add Antigravity quota

## Status

Archived

Delivered for issue #64 in two pull requests:
[PR #65](https://github.com/baktiaditya/ai-usage-dashboard/pull/65) removed the **Today** chart, and
the pull request from branch `feat/antigravity-quota` added the provider. The contract lives in
[plan §3.1 and §3.2](../../plan/ai-usage-dashboard-implementation-plan.md),
[M0 discovery](../../discovery/m0-discovery.md), and [Setup](../../operations/setup.md) §2; the
delivery is recorded in the [log](../../log.md#2026-12-23). The canonical documents above state the
delivered rules; this brief is not updated further.

The status above must match the directory that contains this brief. Move the file with
`git mv` when its readiness changes.

This is a backlog implementation brief, not a canonical product or operations
contract. It does not override `docs/plan/ai-usage-dashboard-implementation-plan.md`,
`docs/discovery/m0-discovery.md`, `docs/operations/setup.md`, or `docs/log.md`.

Related issue: [#64](https://github.com/baktiaditya/ai-usage-dashboard/issues/64)

## Objective

The dashboard shows a sixth card, **Antigravity**, with the account's two quota groups, "Gemini"
and "Claude and GPT", and the 5-hour and weekly window of each. It sits to the left of OpenCode Go,
and the OpenCode Go card returns to normal width without its **Today** chart, so the six cards form
three even rows. The Antigravity card follows the same freshness, history, and failure rules as the
other quota cards, with one advisory rule of its own.

## Context

On 2026-12-23 the user asked to monitor the quota of `agy`, the Antigravity CLI, and settled the
decisions below. They are recorded in the [log](../../log.md#2026-12-23) and in
[plan §3.1 and §3.2](../../plan/ai-usage-dashboard-implementation-plan.md). The live evidence is in
[M0 discovery](../../discovery/m0-discovery.md), under "Antigravity".

The source is `agy usage --json`. It starts no conversation and reports zero tokens. The parts the
adapter reads:

```
{ status: "SUCCESS",
  command: { data: { groups: [
    { name: "Gemini Models",
      buckets: [
        { id: "gemini-weekly", window: "weekly", remaining_fraction: 0..1, reset_time?: ISO-8601 },
        { id: "gemini-5h",     window: "5h",     remaining_fraction: 0..1, reset_time?: ISO-8601 } ] },
    { name: "Claude and GPT models",
      buckets: [ { id: "3p-weekly", … }, { id: "3p-5h", … } ] } ] } } }
```

Facts that constrain the design:

- **A plain call starts every MCP server the user configured in Antigravity.** On this machine one
  call ran nine processes, several of them `npm exec`. No documented flag, setting, or variable
  turns this off. With an empty, separate `HOME` the same call ran one process, took about three
  seconds, and returned the same quota.
- **The sign-in is kept in the OS keyring**, so it is still found from the separate `HOME`. When no
  keyring is reachable, `agy` falls back to a file under the real `HOME`, which the separate one
  does not see. Such a machine reads as signed out.
- **`agy` updates itself in the background.** `AGY_CLI_DISABLE_AUTO_UPDATE=true` prevents it for one
  call.
- **`agy` writes the account email to its log file.** `--log-file /dev/null`, placed before the
  subcommand, prevents the file. `agy login --status` prints the email on stdout.
- **`agy login --status` exits 0 when signed in, but its exit 1 has two causes.** It checks the saved
  sign-in over the network, so it exits 1 both when signed out and when Google cannot be reached.
  Only stderr separates them: `not signed in; …` against `could not verify saved credentials: …`.
  `usage` exits 1 in both cases too.
- **An unused window has no real reset time.** At 100% remaining, the Gemini 5-hour window reports a
  reset exactly five hours after each call, and the Claude and GPT windows omit `reset_time`.
- **The JSON has no documented schema or stability promise.** `remaining_fraction` is omitted when
  Antigravity has no quota information for a bucket.
- **The installed collector and web units mount the home directory read-only**, except the data
  directory, `CODEX_HOME`, and, for the web unit, the checkout's `.next/cache`.

## Dependencies and Gates

None. The user settled every product decision on 2026-12-23, and the source is verified live on
Linux. PR 2 below starts after PR 1 is on its branch's final head.

## Scope

### In scope

- PR 1: remove the **Today** chart, its query, its overview field, its tests, and its Setup text.
- PR 2: the `antigravity` provider from adapter to card, history, demo data, and documentation.
- PR 2: `agy` discovery in the systemd installer, the managed Linux installer, and the launchd
  installer.

### Out of scope

- AI credits. `agy usage` does not report them.
- The status-line payload as a source, and any change to the user's Antigravity settings.
- Reading Antigravity's keyring entry, token files, or databases.
- A key or a switch in Settings.
- Claiming macOS support for this card. It ships marked untested.
- A new history view for OpenCode Go. The History panel already covers it.

## Approach

### PR 1: remove the Today chart

1. Delete `src/components/today-quota-chart.tsx` and its use in `provider-card.tsx`, including the
   full-width and two-column layout that only `card.today` turns on.
2. Remove `today` and `TODAY_CHART_PROVIDERS` from `src/lib/queries/overview.ts`, then
   `buildQuotaToday`, its types, and any helper in `history.ts`, `time.ts`, or `chart-parts.tsx` that
   nothing else uses. Prove "nothing else" with a search, not from this list.
3. Remove or adjust the tests that cover only the chart. Keep every test of the History panel.
4. Remove the full-width and **Today** paragraph from Setup §4, OpenCode Go.

### PR 2: the Antigravity provider

1. **Domain.** Add `antigravity` to `PROVIDERS` between `claude` and `opencode_go`; that order drives
   the grid and the history picker. Label "Antigravity", kind `quota`. It is not a credential
   provider. Add it to `PROVIDER_PATTERN` and `PULL_PROVIDERS`.
2. **Migration `0005`.** Widen the `provider` CHECK of `collector_attempts` and `provider_snapshots`
   with the FK-safe rebuild that `0004` uses. `provider_credentials` does not change. Regenerate
   `migrations.generated.ts` with `pnpm run db:build-migrations`.
3. **Adapter, `src/lib/adapters/antigravity.ts`.**
   - Run `agy --log-file /dev/null usage --json` without a shell, with stdin closed, bounded output,
     and the child reaped on every exit path, abort included.
   - Pass a minimal environment: `HOME` set to `<AUD_DATA_DIR>/agy-home`, created with mode `0700`;
     `AGY_CLI_DISABLE_AUTO_UPDATE=true`; `PATH`; and, when present, the locale, D-Bus, XDG runtime,
     proxy, and CA variables the CLI needs. Never pass the user's real `HOME`.
   - The rules above apply to every `agy` call, `--version` and `login --status` included. One
     20-second budget covers all calls of a collection and ends as `timeout`. Output over the bound is
     `process_failed` for `usage` and `login --status`. Exit 0 from `usage` with a `status` other than
     `SUCCESS`, or with output that is not JSON, is `schema_mismatch`.
   - Keep the directory between runs. Two overlapping runs, such as a scheduled run and a manual
     refresh, must both succeed.
   - Take the group key from the bucket id by removing its `-<window>` suffix (`gemini`, `3p`) and
     store it as `bucketId`. Store the source's window name, `5h` or `weekly`, as `windowKind`, so a
     threshold key reads `antigravity:gemini:5h`. Map `5h` to 300 minutes and `weekly` to 10080.
   - Store `usedPercent` as `(1 - remaining_fraction) * 100`. When `remaining_fraction` is exactly 1,
     store `resetsAt` as `null`.
   - Accept any group whose buckets are well formed. No groups, a group with no buckets, an unknown
     window, an id without its window suffix, a duplicate group and window, or a missing or
     out-of-range fraction is `schema_mismatch` and stores nothing. A used window without a valid
     `reset_time` is `schema_mismatch` too.
   - Set `sourceVersion` to `antigravity-cli/<version>` from `agy --version`. The version is
     diagnostic: when that call fails, exceeds the output bound, or prints no readable version, store
     `antigravity-cli/unknown` and keep the quota. Only the shared budget running out still ends the
     collection, as `timeout`. `usageAllowed` and `limitReachedCode` are `null`; the source reports
     neither.
   - Map failures by exit code first: no executable is `cli_not_found`, and a process that cannot
     start is `process_failed`. After a failed `usage` call, run `login --status`. Exit 0 is
     `upstream_error`. After exit 1, look in memory for the signed-out sentence, `not signed in`, on
     stderr: with it the result is `not_configured`. Everything else is `network_error`, so a change in
     the CLI's wording reads as an error and never as signed out. This is the only place that reads
     message text. Never store, log, or return the CLI's stdout or stderr.
   - Give `not_configured` a hint for this provider: sign in with `agy login`, and note that the
     sign-in must be in the system keyring. The shared hint points at Settings, which is wrong here.
4. **Advisory.** For `antigravity` only, judge each group by its worst window with the existing
   thresholds. Every group at its switch threshold yields `switch_suggested`. Otherwise any group at
   a watch or switch threshold yields `watch`. Otherwise `ok`. Each reason names its group.
   Codex, which can also report several buckets, keeps the current worst-window rule.
5. **Labels.** Show `gemini` as "Gemini" and `3p` as "Claude and GPT". An unknown group shows its key.
   Use the same label in the card, the history legend, and the advisory.
6. **Card.** List the windows by group under a group heading, shortest window first. An Antigravity
   window with no usage and no reset time reads `not started`, with no reset line. Both groups have
   the same window names, so this card's test ids name the group too: `window-antigravity-gemini-5h`.
   The other providers' cards do not change. The page subtitle counts six providers.
7. **Logo.** Add the Antigravity mark in the style and with the attribution of the existing marks,
   and add its name to `THIRD_PARTY_NOTICES.md`.
8. **Installers.** Find `agy` as `codex` is found and add its directory to the baked `PATH`; warn, and
   continue, when it is absent. The managed installer records the directory on a fresh install, and on
   a repair run when the stored config has none. `update` cannot add it, because the installed
   release's manager performs the update. Setup therefore tells existing users to re-run the installer
   once after the update, at the version now installed and with the dashboard and its timer stopped: a
   repair refuses another release and a database that is in use.
   The state reader rejects unknown keys. An existing state file without the new key must still load,
   and the key is left out, not written as `null`, while no directory is known, so that a recovery that
   returns to the previous release writes a state that release can read. Prove all three: the repair
   run, the old state file, and the recovery.
9. **Demo data and docs.** Extend `scripts/seed-demo.ts`; update the README provider table,
   prerequisites, and "Connect your providers" steps, the provider list in
   `.github/ISSUE_TEMPLATE/bug_report.yml`, Setup, and `docs/log.md`. The README's managed-install
   section also says how providers are set up, "keys are entered later in Settings, and Codex stays
   with the Codex CLI"; add Antigravity there. Remove the "not implemented yet" notes from plan §3.1
   and §3.2, correct the provider counts in plan §1, §3.2, and §7, update the M0 heading and the gate
   count in `docs/index.md` and `docs/discovery/index.md`, and regenerate `docs/assets/dashboard.png`
   from the demo data. Setup states what is untested on macOS: a separate `HOME` may hide the login
   Keychain. Add that check to the launchd brief's Mac checklist.

## Files Touched

| Path                                                                        | Change                                                  |
| --------------------------------------------------------------------------- | ------------------------------------------------------- |
| `src/components/today-quota-chart.tsx`                                      | PR 1: deleted                                           |
| `src/components/provider-card.tsx`                                          | PR 1: chart layout removed. PR 2: groups, `not started` |
| `src/lib/queries/overview.ts`, `src/lib/queries/history.ts`                 | PR 1: Today query removed. PR 2: labels, hint           |
| `src/lib/time.ts`                                                           | PR 1: hour helpers used only by the chart removed       |
| `src/lib/domain.ts`, `src/lib/config.ts`, `src/lib/freshness.ts`            | PR 2: register the provider                             |
| `drizzle/0005_antigravity_provider.sql`, `src/lib/db/schema.ts`             | PR 2: widened CHECK and enums                           |
| `src/lib/db/migrations.generated.ts`                                        | PR 2: regenerated                                       |
| `src/lib/adapters/antigravity.ts`, `src/lib/collector/index.ts`             | PR 2: new adapter, registered                           |
| `src/lib/advisory/index.ts`, `src/lib/queries/labels.ts`                    | PR 2: group rule, group labels                          |
| `src/components/provider-logo.tsx`, `src/app/globals.css`                   | PR 2: logo and colour token                             |
| `src/components/dashboard.tsx`                                              | PR 2: provider count in the subtitle                    |
| `scripts/install-systemd.sh`, `scripts/install-launchd.sh`                  | PR 2: `agy` on the baked `PATH`                         |
| `src/lib/installation/{manager,manager-support,state}.ts`                   | PR 2: `agy` directory in the managed state              |
| `scripts/seed-demo.ts`                                                      | PR 1: hourly readings removed. PR 2: demo card, history |
| `tests/fixtures/antigravity/*.json`                                         | PR 2: synthetic fixtures                                |
| `tests/unit/*`, `tests/integration/*`, `tests/e2e/*`, `tests/live/*`        | PR 1 and 2: suites that enumerate providers or cards    |
| `README.md`, `docs/operations/setup.md`, `docs/log.md`                      | PR 1 and 2: documentation                               |
| `THIRD_PARTY_NOTICES.md`, `.github/ISSUE_TEMPLATE/bug_report.yml`           | PR 2: logo notice, provider option                      |
| `docs/plan/ai-usage-dashboard-implementation-plan.md`                       | PR 1: contract. PR 2: status notes, provider counts     |
| `docs/discovery/m0-discovery.md`                                            | PR 1: live evidence. PR 2: heading                      |
| `docs/index.md`, `docs/discovery/index.md`                                  | PR 2: gate count                                        |
| `docs/backlog/ready-for-agent/schedule-collection-with-launchd-on-macos.md` | PR 2: Keychain check in the Mac checklist               |
| `docs/assets/dashboard.png`                                                 | PR 2: regenerated from the demo data                    |

## Acceptance Criteria

PR 1:

- [ ] No source, test, or operations document refers to the Today chart, and the overview response
      has no `today` field. Archived briefs and past log entries stay as written.
- [ ] At a desktop viewport the OpenCode Go card is as wide as the Codex card. The History panel
      still draws its three series.

PR 2:

- [ ] At a desktop viewport the cards read, row by row: Codex and Claude Code, Antigravity and
      OpenCode Go, DeepSeek and OpenRouter.
- [ ] With the valid fixture, the card shows both groups with a "5 hour" and a "7 day" window each,
      and used percentages and reset times that match the fixture. The windows are stored under the
      group's `bucketId` and the `windowKind` `5h` or `weekly`, and each has its own test id.
- [ ] A window at 100% remaining shows `not started` and no reset time, whether or not the source
      sent one.
- [ ] A third well-formed group appears on the card and counts in the advisory. Each malformed case
      in the adapter step yields `schema_mismatch` and stores no snapshot.
- [ ] One group at its switch threshold yields `watch` and names that group. Every group at its
      switch threshold yields `switch_suggested`. Codex advisories are unchanged.
- [ ] No `agy` on `PATH` renders `unavailable` with `cli_not_found`; signed out renders `unavailable`
      with the `agy login` hint; a failed `usage` call while `login --status` exits 0 renders `error`
      with `upstream_error`.
- [ ] With a valid sign-in and no network, `login --status` exits 1 and the card renders `error` with
      `network_error`, without the `agy login` hint. So does any exit 1 whose stderr lacks the
      signed-out sentence.
- [ ] Output over the bound from `usage` or `login --status` is `process_failed`, and a budget used up
      by any of the calls is `timeout`.
- [ ] When `agy --version` fails or prints no readable version, the quota is still stored, with
      `sourceVersion` `antigravity-cli/unknown`.
- [ ] Every `agy` call, `--version` and `login --status` included, receives the separate `HOME`, the
      auto-update switch, and `--log-file /dev/null`, and never the real `HOME`. The child is gone after
      success, failure, timeout, and abort.
- [ ] No account email or raw CLI output reaches the database, a log, an API response, or a file under
      the data directory. Tests use a fake `agy` that prints a synthetic address on both streams.
- [ ] Migrating a populated `0004` database to `0005` keeps every row and id in every table, and
      `foreign_key_check` and `integrity_check` pass.
- [ ] Each installer bakes the `agy` directory into `PATH`, and still succeeds with a warning without
      it. For the managed installer, tests prove that a repair run fills in a missing directory, that a
      state file without the key loads, and that a recovery to the previous release writes a state
      without the key, which that release's reader accepts.
- [ ] A live collection on Linux succeeds from a unit with the collector's hardening, runs no MCP
      server, and leaves the installed `agy` version unchanged.
- [ ] No document says Antigravity is not built or miscounts the providers, and the README screenshot
      shows the six cards. Past log entries and archived briefs stay as written.
- [ ] `pnpm run verify`, `pnpm run test:e2e`, and the OKF validator pass for each PR.

## Testing

While iterating on PR 2:

```bash
pnpm exec vitest run tests/unit/adapter-antigravity.test.ts tests/unit/advisory.test.ts
pnpm exec vitest run tests/integration/migration-0005.test.ts tests/integration/collector.test.ts
pnpm exec vitest run tests/integration/installation.test.ts tests/integration/install-launchd.test.ts
```

Final gates for each PR: `pnpm run verify`, `pnpm run test:e2e`, and
`python3 .agents/skills/okf-sync/scripts/validate_okf_bundle.py`. The e2e run rebuilds `.next`, so
never run it in the production checkout.

The live check uses the machine's own Antigravity sign-in and a disposable data directory. Record the
outcome without percentages, reset times, or account data.

macOS stays unperformed. Rollout follows the
[production runbook](../../operations/production-checkout.md), with a backup before migration `0005`
and a rerun of the systemd installer, because the units keep the `PATH` from their last install.

## Open Questions
