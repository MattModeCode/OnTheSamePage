/**
 * Counts what a crawl refused to take.
 *
 * A crawler that skips silently and a crawler that found nothing look identical
 * from the outside. This is the difference between them: every skip is noted
 * with a reason, repeats are folded into a count, and the result is carried out
 * of the crawl rather than discarded with the stack frame.
 */

import type { CrawlSkip, SkipReason } from '../types.js';

export class SkipLedger {
  readonly #counts = new Map<string, { reason: SkipReason; detail: string; count: number }>();

  note(reason: SkipReason, detail: string): void {
    const key = `${reason}\u0000${detail}`;
    const existing = this.#counts.get(key);
    if (existing === undefined) {
      this.#counts.set(key, { reason, detail, count: 1 });
      return;
    }
    this.#counts.set(key, { ...existing, count: existing.count + 1 });
  }

  /** Sorted so two runs of the same crawl produce byte-identical artifacts. */
  get entries(): readonly CrawlSkip[] {
    return [...this.#counts.values()].sort(
      (a, b) => a.reason.localeCompare(b.reason) || a.detail.localeCompare(b.detail),
    );
  }

  get total(): number {
    let sum = 0;
    for (const entry of this.#counts.values()) sum += entry.count;
    return sum;
  }
}

/** How many things a whole run could not reach, across every course. */
export function countSkips(skips: Readonly<Record<string, readonly CrawlSkip[]>>): number {
  let total = 0;
  for (const entries of Object.values(skips ?? {})) {
    for (const entry of entries) total += entry.count;
  }
  return total;
}
