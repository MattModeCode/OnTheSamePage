'use strict';

const TICK_MS = 60 * 1000;
const MINUTE_MS = 60 * 1000;
// A job that never settles (a hung request, a stalled player) must not stop its site for good.
const DEFAULT_TIMEOUT_MINUTES = 12 * 60;
const MAX_RETRY_MINUTES = 60;

// Runs each job when it is due: at start, then every `intervalMinutes()`, and again on wake.
// A job may add `shouldRun()`: checked last, only for a scheduled turn (runNow skips it), and a false leaves the job due for the next tick.
// A job does not overlap itself unless the watchdog gave up on it. A failure delays only that job's next attempt, by 1, 2, 4 ... minutes
// (never more than its interval), so a wake before Wi-Fi is back retries soon, not hours later.
function createScheduler({ jobs, now = Date.now, setTimer = setInterval, clearTimer = clearInterval, onError = () => {} }) {
  const state = new Map(jobs.map((job) => [job.id, { lastStart: -Infinity, running: null, failures: 0, retryAt: 0 }]));
  let timer = null;

  const isDue = (job) => {
    const entry = state.get(job.id);
    return job.enabled() && !entry.running && now() >= entry.retryAt && now() - entry.lastStart >= job.intervalMinutes() * MINUTE_MS
      && (job.shouldRun ? job.shouldRun() : true);
  };

  function runNow(id, { scheduled = false } = {}) {
    const job = jobs.find((candidate) => candidate.id === id);
    const entry = state.get(id);
    if (!job) throw new Error(`Unknown job ${id}`);
    if (entry.running) return entry.running;
    entry.lastStart = now();
    const limit = (job.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES) * MINUTE_MS;
    let watchdog = null;
    const stalled = new Promise((_, reject) => { watchdog = setTimeout(() => reject(new Error(`${id} did not finish within ${job.timeoutMinutes ?? DEFAULT_TIMEOUT_MINUTES} minutes`)), limit); });
    const running = Promise.race([Promise.resolve().then(() => job.run({ scheduled })), stalled])
      .then((ran) => {
        entry.failures = 0;
        entry.retryAt = 0;
        if (ran === false) entry.lastStart = -Infinity;
      })
      .catch((error) => {
        entry.failures += 1;
        const wait = Math.min(2 ** (entry.failures - 1), MAX_RETRY_MINUTES, job.intervalMinutes());
        entry.retryAt = now() + wait * MINUTE_MS;
        entry.lastStart = -Infinity;
        onError(id, error);
      })
      .finally(() => { clearTimeout(watchdog); if (entry.running === running) entry.running = null; });
    entry.running = running;
    return running;
  }

  function tick() {
    return Promise.all(jobs.filter(isDue).map((job) => runNow(job.id, { scheduled: true })));
  }

  return {
    start() { if (!timer) { timer = setTimer(() => void tick(), TICK_MS); } return tick(); },
    stop() { if (timer) { clearTimer(timer); timer = null; } },
    // After sleep the interval may have long passed, so everything due runs straight away.
    wake: tick,
    tick,
    runNow,
    isRunning: (id) => Boolean(state.get(id)?.running),
  };
}

module.exports = { createScheduler };
