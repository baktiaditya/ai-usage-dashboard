-- ---------------------------------------------------------------------------
-- 0005_antigravity_provider — Antigravity joins as a sixth provider
--
-- Plan §3.1: Antigravity is a quota provider read through its own CLI. The
-- provider CHECK of collector_attempts and provider_snapshots must admit
-- 'antigravity', and SQLite cannot alter a CHECK in place, so both tables are
-- rebuilt. provider_credentials does not change: the CLI keeps its own sign-in
-- and no key is saved here.
--
-- Both tables are parents of ON DELETE CASCADE keys, so this follows 0004
-- exactly: runMigrations applies it with foreign keys off and runs
-- PRAGMA foreign_key_check before commit. Each table is created as
-- <table>_rebuild, filled with every row and its id, and renamed into place
-- after the old one is dropped. Every column, constraint and index is otherwise
-- copied verbatim from 0004. AUTOINCREMENT continues from the highest copied id.
-- ---------------------------------------------------------------------------

CREATE TABLE collector_attempts_rebuild (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id       INTEGER NOT NULL REFERENCES collector_runs (id) ON DELETE CASCADE,
  provider     TEXT NOT NULL CHECK (provider IN ('codex', 'claude', 'deepseek', 'openrouter', 'opencode_go', 'antigravity')),
  outcome      TEXT NOT NULL CHECK (outcome IN ('success', 'unavailable', 'error')),
  started_at   TEXT NOT NULL,
  finished_at  TEXT NOT NULL,
  error_code   TEXT,
  safe_message TEXT,
  retry_count  INTEGER NOT NULL DEFAULT 0,
  -- A failed attempt must explain itself; a successful one must not carry an
  -- error code that the UI would then have to ignore.
  CHECK (
    (outcome = 'success' AND error_code IS NULL) OR
    (outcome <> 'success' AND error_code IS NOT NULL)
  )
) STRICT;

INSERT INTO collector_attempts_rebuild
  (id, run_id, provider, outcome, started_at, finished_at, error_code, safe_message, retry_count)
SELECT id, run_id, provider, outcome, started_at, finished_at, error_code, safe_message, retry_count
FROM collector_attempts;

DROP TABLE collector_attempts;

ALTER TABLE collector_attempts_rebuild RENAME TO collector_attempts;

CREATE INDEX idx_collector_attempts_provider_started
  ON collector_attempts (provider, started_at DESC);
CREATE INDEX idx_collector_attempts_run ON collector_attempts (run_id);

CREATE TABLE provider_snapshots_rebuild (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  collector_attempt_id INTEGER NOT NULL REFERENCES collector_attempts (id) ON DELETE CASCADE,
  provider            TEXT NOT NULL CHECK (provider IN ('codex', 'claude', 'deepseek', 'openrouter', 'opencode_go', 'antigravity')),
  kind                TEXT NOT NULL CHECK (kind IN ('quota', 'credit')),
  source_observed_at  TEXT NOT NULL,
  collected_at        TEXT NOT NULL,
  source_version      TEXT NOT NULL,
  schema_version      INTEGER NOT NULL,
  source_event_id     TEXT,
  usage_allowed       INTEGER CHECK (usage_allowed IN (0, 1)),
  limit_reached_code  TEXT
) STRICT;

INSERT INTO provider_snapshots_rebuild
  (id, collector_attempt_id, provider, kind, source_observed_at, collected_at, source_version,
   schema_version, source_event_id, usage_allowed, limit_reached_code)
SELECT id, collector_attempt_id, provider, kind, source_observed_at, collected_at, source_version,
       schema_version, source_event_id, usage_allowed, limit_reached_code
FROM provider_snapshots;

DROP TABLE provider_snapshots;

ALTER TABLE provider_snapshots_rebuild RENAME TO provider_snapshots;

-- Partial uniqueness: polled sources (NULL event id) are never deduplicated,
-- event sources are. Re-ingesting the same Claude status-line event is a no-op.
CREATE UNIQUE INDEX uq_provider_snapshots_event
  ON provider_snapshots (provider, source_event_id)
  WHERE source_event_id IS NOT NULL;

CREATE INDEX idx_provider_snapshots_provider_observed
  ON provider_snapshots (provider, source_observed_at DESC);
CREATE INDEX idx_provider_snapshots_collected ON provider_snapshots (collected_at);
