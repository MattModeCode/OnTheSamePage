/** A concurrency limiter that never exceeds its cap, with an observable high-water mark. */

export interface PoolStats {
  readonly inFlight: number;
  readonly peakInFlight: number;
  readonly completed: number;
}

export class ConcurrencyPool {
  readonly #limit: number;
  #inFlight = 0;
  #peak = 0;
  #completed = 0;
  readonly #waiting: Array<() => void> = [];

  constructor(limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError(`concurrency limit must be a positive integer, got ${limit}`);
    }
    this.#limit = limit;
  }

  get stats(): PoolStats {
    return { inFlight: this.#inFlight, peakInFlight: this.#peak, completed: this.#completed };
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.#acquire();
    try {
      return await task();
    } finally {
      this.#release();
    }
  }

  /** Run every task, preserving input order in the result, never exceeding the cap. */
  async map<I, O>(items: readonly I[], fn: (item: I, index: number) => Promise<O>): Promise<O[]> {
    return Promise.all(items.map((item, index) => this.run(() => fn(item, index))));
  }

  async #acquire(): Promise<void> {
    if (this.#inFlight >= this.#limit) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    }
    this.#inFlight += 1;
    if (this.#inFlight > this.#peak) this.#peak = this.#inFlight;
  }

  #release(): void {
    this.#inFlight -= 1;
    this.#completed += 1;
    const next = this.#waiting.shift();
    if (next !== undefined) next();
  }
}
