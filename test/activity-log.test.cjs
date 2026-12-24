'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openActivityLog, KEEP } = require('../src/activity-log.cjs');

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ots-log-')), 'activity.log');
const event = (n) => ({ id: String(n), time: n, message: `event ${n}`, kind: 'info' });

test('events come back after a restart, oldest first', () => {
  const target = file();
  const first = openActivityLog(target);
  [1, 2, 3].forEach((n) => first.append(event(n)));
  assert.deepEqual(openActivityLog(target).read().map((e) => e.time), [1, 2, 3]);
});

test('keeps only the most recent events and ignores a torn line', () => {
  const target = file();
  const log = openActivityLog(target);
  for (let n = 0; n < KEEP + 20; n += 1) log.append(event(n));
  fs.appendFileSync(target, '{"message":"cut off');
  const read = log.read();
  assert.equal(read.length, KEEP);
  assert.equal(read.at(-1).time, KEEP + 19);
});

test('a missing file reads as empty and an unwritable one does not throw', () => {
  assert.deepEqual(openActivityLog(path.join(os.tmpdir(), 'nope-ots', 'x.log')).read(), []);
  assert.doesNotThrow(() => openActivityLog(path.join(os.tmpdir(), 'nope-ots', 'x.log')).append(event(1)));
});

const events = require('../src/activity/events.cjs');
const opts = { locale: 'en-CA', timeZone: 'America/Toronto' };
const card = { title: 'Assignment 6', course: 'PHYSICS 1D03', dueAt: '2026-11-27T04:59:00Z' };

test('an event saved before audiences existed reads back as technical detail', () => {
  const target = file();
  fs.writeFileSync(target, `${JSON.stringify({ id: '1', time: 1, message: 'Brightspace sync: 3 new', kind: 'success' })}\n`);
  assert.deepEqual(openActivityLog(target).read(), [{ id: '1', time: 1, message: 'Brightspace sync: 3 new', kind: 'success', audience: 'detail' }]);
});

test('audience, category and course survive a restart; junk is dropped', () => {
  const target = file();
  const log = openActivityLog(target);
  log.append({ id: '1', time: 1, message: 'x is due soon.', kind: 'success', audience: 'user', category: 'new', course: 'MATH 1ZA3', extra: 'no' });
  log.append({ id: '2', time: 2, message: 'y', kind: 'weird', audience: 'everyone', category: 'bogus' });
  const [first, second] = openActivityLog(target).read();
  assert.deepEqual(first, { id: '1', time: 1, message: 'x is due soon.', kind: 'success', audience: 'user', category: 'new', course: 'MATH 1ZA3' });
  assert.deepEqual(second, { id: '2', time: 2, message: 'y', kind: 'info', audience: 'detail' });
});

test('board changes become one plain sentence with a category and the course', () => {
  assert.deepEqual(events.cardEvent({ card, change: 'created' }, opts), { audience: 'user', category: 'new', message: 'Assignment 6 is due Thu, Nov 26, 11:59 p.m.', kind: 'success', course: 'PHYSICS 1D03' });
  assert.equal(events.cardEvent({ card, change: 'moved' }, opts).message, 'Assignment 6 moved to Thu, Nov 26, 11:59 p.m.');
  assert.equal(events.cardEvent({ card, change: 'finished' }, { ...opts, automatic: true }).message, 'Assignment 6 was checked off for you.');
  assert.equal(events.cardEvent({ card, change: 'finished' }, opts).category, 'done');
  assert.equal(events.cardEvent({ card, change: 'unchanged' }, opts), null);
  assert.equal(events.cardEvent({ card: { ...card, dueAt: null }, change: 'created' }, opts).message, 'Assignment 6 was added without a date.');
});

test('automatic Activity names the site and result, while technical history stays hidden', () => {
  const card = { id: 'assignment-id', title: 'Assignment 6', course: 'Physics', source: 'loncapa', progressDone: 8, progressTotal: 9 };
  const reopened = events.cardEvent({ card, change: 'reopened', automatic: true });
  assert.match(reopened.message, /LON-CAPA now shows 8 of 9 problems complete/);
  assert.equal(events.isVisible(reopened), true);
  const avenue = { ...card, source: 'avenue' };
  assert.match(events.cardEvent({ card: avenue, change: 'finished', automatic: true }).message, /Brightspace confirmed your submission/);
  assert.match(events.cardEvent({ card: avenue, change: 'reopened', automatic: true }).message, /Brightspace now shows the assignment as unsubmitted/);
  for (const event of [events.problem('Failed'), events.needsYou('Sign in'), events.filesEvent(1), { audience: 'detail' }]) {
    assert.equal(events.isVisible(event), false);
  }
});

test('counts say nothing when there is nothing new', () => {
  assert.equal(events.noticesEvent(0), null);
  assert.equal(events.filesEvent(0), null);
  assert.equal(events.foundEvent(0), null);
  assert.equal(events.noticesEvent(1).message, '1 new notice from Brightspace.');
  assert.equal(events.filesEvent(4).message, '4 new files saved from Brightspace.');
  assert.equal(events.foundEvent(2).message, '2 deadlines found in announcements or files.');
  assert.deepEqual([events.needsYou('x').category, events.problem('y').category, events.problem('y').kind], ['needs-you', 'problem', 'error']);
});

test('background diagnostics cannot evict recent user activity during log rotation', () => {
  const target = file();
  const log = openActivityLog(target);
  log.append({ ...event(1), audience: 'user', category: 'done' });
  fs.appendFileSync(target, Array.from({ length: 1600 }, (_, i) => JSON.stringify({ ...event(i + 2), message: 'x'.repeat(350) })).join('\n') + '\n');
  log.append(event(1602));
  assert.equal(log.read().length, KEEP);
  assert.deepEqual(openActivityLog(target).readVisible().map(({ id }) => id), ['1']);
});
