/** Retry timing for a crawler that must not look like an attack. */

export const BASE_DELAY_MS = 500;
export const MAX_DELAY_MS = 60_000;

export interface RetryDecision {
  readonly retry: boolean;
  readonly delayMs: number;
  readonly reason: string;
}

/** Parse Retry-After, which is either delta-seconds or an HTTP date. */
export function parseRetryAfter(header: string | null, now: number = Date.now()): number | null {
  if (header === null) return null;
  const trimmed = header.trim();
  if (trimmed === '') return null;

  if (/^\d+$/.test(trimmed)) return Math.max(0, Number(trimmed) * 1000);

  const asDate = Date.parse(trimmed);
  if (Number.isNaN(asDate)) return null;
  return Math.max(0, asDate - now);
}

/** Exponential backoff with full jitter, clamped to MAX_DELAY_MS. */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const exponent = Math.max(0, attempt - 1);
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** exponent);
  return Math.floor(random() * ceiling);
}

/**
 * Decide what to do with an HTTP response. A Retry-After header always wins over
 * computed backoff so the server's own pacing is honoured.
 */
export function decideRetry(
  status: number,
  attempt: number,
  maxAttempts: number,
  retryAfter: string | null = null,
  now: number = Date.now(),
  random: () => number = Math.random,
): RetryDecision {
  if (status === 401 || status === 403) {
    return { retry: false, delayMs: 0, reason: 'auth' };
  }
  if (status >= 200 && status < 400) {
    return { retry: false, delayMs: 0, reason: 'ok' };
  }
  if (status !== 429 && status < 500) {
    return { retry: false, delayMs: 0, reason: `client-${status}` };
  }
  if (attempt >= maxAttempts) {
    return { retry: false, delayMs: 0, reason: 'attempts-exhausted' };
  }

  const honoured = parseRetryAfter(retryAfter, now);
  const computed = backoffDelay(attempt, random);
  const delayMs = honoured === null ? computed : Math.max(honoured, computed);
  return { retry: true, delayMs, reason: status === 429 ? 'rate-limited' : `server-${status}` };
}
