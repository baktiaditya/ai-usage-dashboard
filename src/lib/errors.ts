/**
 * Collection error taxonomy.
 *
 * Codes are stable, safe to persist, and safe to render. They deliberately
 * carry no upstream text: a `safeMessage` is produced separately and passes
 * through `redactText` first.
 */

import type { Provider } from './domain';

export const ERROR_CODES = [
  /** Credential or source is not configured at all. Not a failure. */
  'not_configured',
  /** The source exists but this account/plan does not expose the data. */
  'not_entitled',
  /** No event has ever arrived from an event-driven source. */
  'no_event_yet',
  /** The local CLI executable was not found on `PATH`. Not a failure. */
  'cli_not_found',
  /** The adapter exceeded its independent timeout. */
  'timeout',
  /** DNS/TCP/TLS failure reaching the upstream. */
  'network_error',
  /** Upstream rejected the credential (HTTP 401). */
  'auth_rejected',
  /** Credential is valid but lacks the required privilege (HTTP 403). */
  'insufficient_scope',
  /** Upstream applied its own rate limit (HTTP 429). */
  'rate_limited',
  /** Upstream 5xx. */
  'upstream_error',
  /** Payload parsed but failed the adapter's schema guard. */
  'schema_mismatch',
  /** Payload is a shape this adapter version does not claim to understand. */
  'version_unsupported',
  /** Child process could not be spawned or exited abnormally. */
  'process_failed',
  /** Local spool/file access problem. */
  'io_error',
  /** Anything not classified above. */
  'unknown_error',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * Codes that mean "there is nothing to collect yet", which the dashboard shows
 * as `unavailable` rather than `error`. An unconfigured provider is a normal
 * state, not a fault.
 */
export const UNAVAILABLE_CODES: ReadonlySet<ErrorCode> = new Set([
  'not_configured',
  'not_entitled',
  'no_event_yet',
  'cli_not_found',
]);

/** Codes where an immediate bounded retry is safe and potentially useful. */
export const RETRYABLE_CODES: ReadonlySet<ErrorCode> = new Set([
  'timeout',
  'network_error',
  'upstream_error',
  'rate_limited',
]);

export function isUnavailable(code: ErrorCode): boolean {
  return UNAVAILABLE_CODES.has(code);
}

export function isRetryable(code: ErrorCode): boolean {
  return RETRYABLE_CODES.has(code);
}

/** Human-readable, secret-free explanation used by the diagnostics panel. */
export const ERROR_CODE_HINTS: Record<ErrorCode, string> = {
  not_configured: 'No credential is saved yet. Add it in Settings.',
  not_entitled: 'This account or plan does not expose the data.',
  no_event_yet: 'No event has been received from this source yet.',
  cli_not_found:
    "The CLI was not found on PATH. Install it or add it to the collector's PATH; an installed service keeps the PATH from install time, so re-run the installer afterwards.",
  timeout: 'The source did not respond within the adapter timeout.',
  network_error: 'The source could not be reached over the network.',
  auth_rejected: 'The credential was rejected by the provider.',
  insufficient_scope: 'The credential lacks the privilege this endpoint requires.',
  rate_limited: 'The provider applied its own rate limit; the next run will retry.',
  upstream_error: 'The provider returned a server-side error.',
  schema_mismatch: 'The response did not match the fields this adapter validates.',
  version_unsupported: 'The response shape is not recognised by this adapter version.',
  process_failed: 'The local CLI process could not be started or exited abnormally.',
  io_error: 'A local file could not be read or written.',
  unknown_error: 'An unclassified error occurred.',
};

/** Where the shared hint would send the user to the wrong place. */
const PROVIDER_ERROR_HINTS: Partial<Record<Provider, Partial<Record<ErrorCode, string>>>> = {
  antigravity: {
    not_configured:
      'Sign in with `agy login`. The sign-in must be in the system keyring; one that agy keeps in a file is not found.',
  },
};

export function errorHint(provider: Provider, code: ErrorCode): string | null {
  // A code read back from the database may come from another release.
  return PROVIDER_ERROR_HINTS[provider]?.[code] ?? ERROR_CODE_HINTS[code] ?? null;
}

/**
 * Thrown when an adapter has nothing to report for this run *and* another run
 * owns the answer. The collector records no attempt for it, so the latest
 * attempt stays the one that actually did the work.
 *
 * Only the composite Claude adapter uses it: a run that lost the quota-probe
 * claim and has no usable spool reading neither probed nor observed anything.
 * Recording `unavailable` or `error` there would be a verdict about a probe it
 * never made, and because it started later it would mask the claimant's result
 * — even one still in flight.
 */
export class CollectionDeferred extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CollectionDeferred';
  }
}

/** Error carrying a taxonomy code. Adapters throw this; the collector maps it. */
export class CollectionError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'CollectionError';
    this.code = code;
  }
}

export function classifyHttpStatus(status: number): ErrorCode {
  if (status === 401) return 'auth_rejected';
  if (status === 403) return 'insufficient_scope';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'upstream_error';
  if (status >= 400) return 'schema_mismatch';
  return 'unknown_error';
}
