# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.1] - 2026-12-23

**Upgrading from `v0.6.0`:** there is no database migration, and an Antigravity card that already works
needs no extra installer run for `agy`. The usual update of a checkout runs the installer anyway
(README, "Update"), so run it from a shell that has `agy` on its `PATH`.

**Upgrading from `v0.5.0` or older:** read the [0.6.0] entry first. Its backup and installer steps and
its removals apply to you.

### Changed

- An unused Antigravity window looks like any other window: `100.0%` left with a full bar, `used 0.0%`,
  and `starts on first use` in place of the reset time. Before, it read only `not started` (Setup §2).

### Fixed

- The README and Setup now say when a rerun of the installer must leave out `--with-web`: when you
  installed only the collector. On macOS, they also say to repeat a custom `--label-prefix` and
  `--log-dir`. The scripts did not change.

## [0.6.0] - 2026-12-23

**Before you upgrade:** back up the database. Migration `0005` rebuilds the two tables that hold
collection attempts and readings, and it runs the first time the new version opens the database. In a
checkout, run `pnpm run db:backup` (Setup §1). A managed `ai-usage-dashboard update` takes a verified
backup itself.

**After you upgrade:** to use the Antigravity card, sign in with `agy login` and run the installer
again from a shell that has `agy` on its `PATH`. Installed services keep the `PATH` of their last
install, so until then the card reads `cli_not_found`.

- Checkout on Linux: `scripts/install-systemd.sh --install --enable --with-web`.
- Checkout on macOS: `scripts/install-launchd.sh --install --enable --with-web`.
- On either, leave out `--with-web` if you installed only the collector.
- Managed installation: run `ai-usage-dashboard update` first. Then stop the dashboard and its timer,
  and run the one-line installer once more with the version that is now installed. The exact commands
  are in Setup §12, "Adding Antigravity to an existing installation".

### Added

- Antigravity is the sixth provider. Its card shows the 5-hour and 7-day windows of each quota group,
  read through the Antigravity CLI (`agy` 1.6.3 or newer) with no key and no setting. A window with
  nothing used reads `not started`. The groups have separate limits, so the card suggests switching
  only when every group is at its switch threshold (Setup §2). The card is **untested on macOS**: the
  CLI runs with a separate `HOME`, which may hide the login Keychain, and a signed-in CLI would then
  read `not_configured`.
- `AUD_THRESHOLDS` accepts Antigravity keys, such as `antigravity:gemini:5h`.

### Changed

- The systemd, launchd, and managed installers add the directory of `agy` to the `PATH` of the
  services, and warn when they do not find it.
- The dashboard shows six cards, with Antigravity between Claude Code and OpenCode Go. The OpenCode Go
  card is as wide as the others.

### Removed

- The **Today** chart on the OpenCode Go card. Its readings stay in the database and in the History
  panel.
- The `today` field in the responses of `GET /api/overview` and
  `POST /api/providers/<provider>/refresh`. A script that reads it must stop doing so.

### Fixed

- A Codex CLI that cannot start because the system has no free file descriptors no longer ends the
  scheduled collection before any provider's result is stored. Codex now reads `process_failed`, and
  the other providers keep their results.

## [0.5.0] - 2026-11-18

### Added

- The Claude Code status line shows the session's effort level next to the model and labels every
  rate-limit window as the share **used** — `[Opus 5.5 · high] | 5h 24% used | 7d 41% used` — so a
  percentage can no longer be read as quota left. Effort is display-only: the spool, collector and
  database are unchanged, and a wrapped status line still prints its own output (Setup §3).

## [0.4.1] - 2026-10-28

### Fixed

- The scheduled collector no longer stops after a user-manager `daemon-reload`. The timer anchors
  its first run with `OnActiveSec=2min` and drops `Persistent=true`, whose stamp could disable a
  past one-shot and leave the timer `active (elapsed)` with no next trigger (Setup §5).

## [0.4.0] - 2026-10-10

### Added

- Installable as an app: the dashboard serves a web app manifest with 192 px and 512 px PNG
  icons and per-scheme theme colors, so Chrome on a phone can install it from the tailnet URL
  and launch it full-screen (Setup §6). No service worker is registered — the dashboard shows
  live data, and a cached shell would present stale quota as current.

## [0.3.0] - 2026-10-10

### Added

- macOS scheduling: per-user launchd LaunchAgents run the collector, and optionally the
  dashboard at login, through `scripts/install-launchd.sh`; an isolated real-Mac harness and a
  macOS 15 ARM64 CI job join the Linux verification. Collection while logged out is out of
  scope, and the user-assisted sleep/wake, logout/login, Login Items, and keyring checks
  remain open.
- The collector run is bounded by a 120-second whole-run deadline, matching the systemd unit's
  `TimeoutStartSec`, so an adapter that never settles ends the run instead of keeping a scheduled
  job alive.
- Phone access over Tailscale: `AUD_ALLOWED_ORIGINS` lets an exact `https` origin pass the
  same-origin guard, so Refresh and Settings work from a phone through `tailscale serve` while
  the server stays bound to loopback (Setup §6).

### Fixed

- A macOS-only crash is prevented before it can happen: Node 24's bundled undici throws
  `EINVAL` from its HTTP/1.1 writer when a peer has reset the connection, which terminated the
  collector or the web server with an uncaught exception. The error is now ignored — it is a
  best-effort QoS hint — while every other error still surfaces.

## [0.2.0] - 2026-10-04

### Added

- Managed Linux installer: `curl … | bash` provisions a private, checksum-verified Node and
  Corepack runtime, detached release checkouts, and hardened user systemd units, without
  touching your default Node, nvm, shell profiles, or a manual checkout. The
  `ai-usage-dashboard` launcher adds `status`, `update` (staged, with database backup and
  automatic rollback), `uninstall` (keeps data and keys), and `claude-statusline`.
- `db:restore` on macOS: the in-use guard falls back to `lsof` where `/proc` is unavailable.

### Changed

- A Codex CLI that is not installed or not on `PATH` now reads `unavailable` with an install
  hint instead of an error, and no longer makes `pnpm run collect` exit `1`.

### Fixed

- A CLI that exits before reading its input no longer crashes the collector with an unhandled
  `EPIPE`; the attempt is recorded as `process_failed`.

## [0.1.0] - 2026-10-03

First public release.

### Added

- Loopback-only dashboard with five provider cards: Codex, Claude Code, and OpenCode Go
  (subscription quota), plus DeepSeek and OpenRouter (prepaid balance).
- One-shot collector (`pnpm run collect`) shared by the systemd timer and manual refresh, with
  SQLite WAL storage, an audit trail for every attempt, 90-day retention, and per-source freshness.
- Optional Claude quota probe, at most one probe per five minutes, which spends a few tokens of
  subscription usage.
- Settings dialog that saves the DeepSeek, OpenRouter, and OpenCode Go keys and the optional Claude
  token into the owner-only database.
- `db:backup` and `db:restore` with an integrity check and a pre-restore copy.
- systemd collector timer and optional web unit, plus a development server on an isolated port and
  data directory.
- MIT license, third-party notices for the Lobe Icons marks, contributing and security policies,
  GitHub issue templates, and CI that runs `pnpm run verify`.

[0.6.1]: https://github.com/baktiaditya/ai-usage-dashboard/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/baktiaditya/ai-usage-dashboard/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/baktiaditya/ai-usage-dashboard/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/baktiaditya/ai-usage-dashboard/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/baktiaditya/ai-usage-dashboard/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/baktiaditya/ai-usage-dashboard/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/baktiaditya/ai-usage-dashboard/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/baktiaditya/ai-usage-dashboard/releases/tag/v0.1.0
