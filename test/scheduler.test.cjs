'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createScheduler } = require('../src/sync/scheduler.cjs');

function harness(overrides = {}) {
  let clock = 1_000_000;
  const runs = [];
  const errors = [];
  const job = { id: 'avenue', enabled: () => true, intervalMinutes: () => 120, run: async () => { runs.push(clock); }, ...overrides };
  const scheduler = createScheduler({ jobs: [job], now: () => clock, setTimer: () => 1, clearTimer: () => {}, onError: (id, error) => errors.push([id, error.message]) });
  return { scheduler, runs, errors, advance: (minutes) => { clock += minutes * 60_000; } };
}

test('runs a job at start, then only once its interval has passed', async () => {
  const { scheduler, runs, advance } = harness();
  await scheduler.start();
  await scheduler.tick();
  assert.equal(runs.length, 1);
  advance(119);
  await scheduler.tick();
  assert.equal(runs.length, 1);
  advance(2);
  await scheduler.tick();
  assert.equal(runs.length, 2);
});

test('a disabled job never runs', async () => {
  const { scheduler, runs } = harness({ enabled: () => false });
  await scheduler.start();
  assert.equal(runs.length, 0);
});

test('a job never overlaps itself', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let started = 0;
  const { scheduler } = harness({ run: async () => { started += 1; await gate; } });
  const first = scheduler.runNow('avenue');
  const second = scheduler.runNow('avenue');
  assert.equal(first, second);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, 1);
  assert.equal(scheduler.isRunning('avenue'), true);
  release();
  await first;
  assert.equal(scheduler.isRunning('avenue'), false);
});

test('a failing job is reported and retried after a short, growing delay', async () => {
  const { scheduler, errors, advance } = harness({ run: async () => { throw new Error('offline'); } });
  await scheduler.start();
  assert.deepEqual(errors, [['avenue', 'offline']]);
  await scheduler.tick();
  assert.equal(errors.length, 1, 'not retried at once');
  advance(1);
  await scheduler.tick();
  assert.equal(errors.length, 2, 'retried after a minute');
  advance(1);
  await scheduler.tick();
  assert.equal(errors.length, 2, 'the wait doubled');
  advance(2);
  await scheduler.tick();
  assert.equal(errors.length, 3);
});

test('a success after failures goes back to the full interval', async () => {
  let fail = true;
  let succeeded = 0;
  const { scheduler, advance } = harness({ run: async () => { if (fail) throw new Error('offline'); succeeded += 1; } });
  await scheduler.start();
  fail = false;
  advance(1);
  await scheduler.tick();
  assert.equal(succeeded, 1);
  advance(10);
  await scheduler.tick();
  assert.equal(succeeded, 1, 'next run waits the full interval');
  advance(120);
  await scheduler.tick();
  assert.equal(succeeded, 2);
});

test('a job that never settles is cut off and may run again', async () => {
  const { scheduler, errors, advance } = harness({ timeoutMinutes: 0.001, run: () => new Promise(() => {}) });
  await scheduler.start();
  assert.match(errors[0][1], /did not finish/);
  assert.equal(scheduler.isRunning('avenue'), false);
  advance(1);
  await scheduler.tick();
  assert.equal(errors.length, 2);
});

test('waking from sleep runs whatever is overdue', async () => {
  const { scheduler, runs, advance } = harness();
  await scheduler.start();
  advance(600);
  await scheduler.wake();
  assert.equal(runs.length, 2);
});

test('rejects an unknown job id', () => {
  assert.throws(() => harness().scheduler.runNow('nope'), /Unknown job/);
});

test('a job held back by shouldRun stays due and runs on the first tick that allows it; runNow ignores the hold', async () => {
  let allowed = false;
  const { scheduler, runs } = harness({ shouldRun: () => allowed });
  await scheduler.start();
  await scheduler.tick();
  assert.equal(runs.length, 0);
  await scheduler.runNow('avenue');
  assert.equal(runs.length, 1, 'an explicit request runs regardless');
  const held = harness({ shouldRun: () => allowed });
  await held.scheduler.tick();
  allowed = true;
  await held.scheduler.tick();
  assert.equal(held.runs.length, 1);
});
