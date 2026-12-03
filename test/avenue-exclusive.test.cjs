'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLock } = require('../src/sync/lock.cjs');
const { skipReason, createSkipNotes } = require('../src/sync/deadline-skip.cjs');

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

test('the lock never runs two tasks at once and keeps the order asked', async () => {
  const lock = createLock();
  const events = [];
  const task = (name) => async () => { events.push(`${name}:start`); await tick(); events.push(`${name}:end`); };
  await Promise.all([lock.run(task('light')), lock.run(task('full')), lock.run(task('light2'))]);
  assert.deepEqual(events, ['light:start', 'light:end', 'full:start', 'full:end', 'light2:start', 'light2:end']);
});

test('a failed task passes its error on and does not block the next', async () => {
  const lock = createLock();
  const failed = lock.run(async () => { throw new Error('boom'); });
  const next = lock.run(async () => 'ok');
  await assert.rejects(failed, /boom/);
  assert.equal(await next, 'ok');
});

const NIGHT = new Date(2026, 10, 17, 3, 0).getTime();
const DAY = new Date(2026, 10, 17, 12, 0).getTime();

test('quiet hours and a blocked account are reasons to stand down; a daytime sign-out is not', () => {
  assert.equal(skipReason({ state: 'signed-out', detail: 'x' }, NIGHT).key, 'quiet');
  assert.equal(skipReason({ state: 'blocked', detail: 'password rejected' }, DAY).key, 'blocked:password rejected');
  assert.equal(skipReason({ state: 'signed-out', detail: 'x' }, DAY), null);
  assert.equal(skipReason({ state: 'unknown', detail: '' }, NIGHT), null);
});

test('the skip is logged once per change of reason, and again after a pass that ran', () => {
  const lines = [];
  const notes = createSkipNotes((message) => lines.push(message));
  const quiet = skipReason({ state: 'signed-out', detail: '' }, NIGHT);
  const blocked = skipReason({ state: 'blocked', detail: 'rejected' }, NIGHT);
  for (let pass = 0; pass < 8; pass += 1) notes.skip(quiet);
  assert.equal(lines.length, 1);
  notes.skip(blocked);
  notes.skip(blocked);
  assert.equal(lines.length, 2);
  notes.resume();
  notes.skip(blocked);
  assert.equal(lines.length, 3);
});
