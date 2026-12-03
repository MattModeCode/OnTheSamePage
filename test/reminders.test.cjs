'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { dueReminders, keyOf, untilLabel } = require('../src/reminders/reminders.cjs');
const { createSentStore } = require('../src/reminders/sent-store.cjs');
const { validateSettings } = require('../src/config.cjs');

const HOUR = 3600 * 1000;
const NOW = Date.parse('2026-11-23T15:00:00Z');
const on = validateSettings({ notifications: { enabled: true } }).notifications;
const card = (id, hoursAhead, extra = {}) => ({ id, title: `Task ${id}`, course: 'MATH 1ZA3', status: 'todo', dueAt: new Date(NOW + hoursAhead * HOUR).toISOString(), ...extra });
const run = (cards, { sent = new Set(), now = NOW, notifications = on } = {}) => dueReminders({ cards, sent, now, notifications, locale: 'en-CA', timeZone: 'America/Toronto' });

test('nothing fires before an offset is reached, or while notifications are off', () => {
  assert.deepEqual(run([card('a', 30)]), { notifications: [], keys: [] });
  assert.deepEqual(run([card('a', 3)], { notifications: { ...on, enabled: false } }), { notifications: [], keys: [] });
  assert.deepEqual(run([card('a', 3)], { notifications: { ...on, offsets: on.offsets.map((offset) => ({ ...offset, enabled: false })) } }), { notifications: [], keys: [] });
});

test('the day-before reminder fires at 24 hours and names the course and the due time', () => {
  const { notifications, keys } = run([card('a', 23.5)]);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].cardId, 'a');
  assert.match(notifications[0].title, /^Due tomorrow: Task a$/);
  assert.match(notifications[0].body, /^MATH 1ZA3 · .*Tue.*9:30/);
  assert.deepEqual(keys, [keyOf(card('a', 23.5), 1440)]);
});

test('the two-hour reminder fires once the first has been sent, and each only once', () => {
  const a = card('a', 1.5);
  const first = run([a], { sent: new Set([keyOf(a, 1440)]) });
  assert.equal(first.notifications[0].title, 'Due in 2 hours: Task a');
  assert.deepEqual(first.keys, [keyOf(a, 120)]);
  assert.deepEqual(run([a], { sent: new Set([keyOf(a, 1440), keyOf(a, 120)]) }), { notifications: [], keys: [] });
});

test('after sleep two offsets can be behind: one notification, both remembered', () => {
  const a = card('a', 1.5);
  const { notifications, keys } = run([a]);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].title, 'Due in 2 hours: Task a', 'the nearest offset names the time left');
  assert.deepEqual([...keys].sort(), [keyOf(a, 1440), keyOf(a, 120)].sort());
});

test('overdue, finished and undated cards never notify', () => {
  assert.deepEqual(run([card('a', -1), card('b', 1, { status: 'done' }), card('c', 1, { dueAt: null })]).notifications, []);
});

test('a moved due date earns its reminders again', () => {
  const before = card('a', 20);
  const sent = new Set([keyOf(before, 1440)]);
  const moved = { ...before, dueAt: new Date(NOW + 21 * HOUR).toISOString() };
  assert.equal(run([before], { sent }).notifications.length, 0);
  assert.equal(run([moved], { sent }).notifications.length, 1);
});

test('a first run with many cards due becomes one summary, not a burst', () => {
  const cards = [card('a', 5), card('b', 6), card('c', 7), card('d', 8), card('e', 9)];
  const { notifications, keys } = run(cards);
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /^5 things are due soon$/);
  assert.match(notifications[0].body, /Task a, Task b, Task c, and 2 more/);
  assert.equal(keys.length, 5, 'every card is remembered');
});

test('an adjustable offset is honoured, in minutes', () => {
  const notifications = { ...on, offsets: [{ enabled: true, minutes: 30 }, { enabled: false, minutes: 120 }] };
  assert.equal(run([card('a', 1)], { notifications }).notifications.length, 0);
  assert.match(run([card('a', 0.4)], { notifications }).notifications[0].title, /^Due in 24 minutes/);
});

test('wording follows the time left', () => {
  assert.equal(untilLabel(30 * 1000), 'in 1 minute');
  assert.equal(untilLabel(40 * 60 * 1000), 'in 40 minutes');
  assert.equal(untilLabel(5 * HOUR), 'in 5 hours');
  assert.equal(untilLabel(30 * HOUR), 'tomorrow');
  assert.equal(untilLabel(72 * HOUR), 'in 3 days');
});

test('the sent store keeps keys across a restart and drops them a day after the due time', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ots-rem-')), 'sent.json');
  const live = keyOf(card('a', 2), 120);
  const stale = keyOf(card('z', -30), 120);
  const store = createSentStore(file);
  assert.equal(store.add([live, stale], NOW), true);
  const again = createSentStore(file);
  assert.equal(again.has(live), true);
  again.add([], NOW);
  assert.equal(createSentStore(file).has(stale), false, 'pruned');
  fs.writeFileSync(file, '{bad');
  assert.equal(createSentStore(file).has(live), false, 'a damaged file starts over');
});

test('work due later the same day never reads as tomorrow', () => {
  // 02:00 Toronto time, due 23:59 the same day: about 22 hours ahead.
  const early = Date.parse('2026-11-23T07:00:00Z');
  const sameDay = { ...card('a', 0), dueAt: '2026-11-24T04:59:00Z' };
  const result = dueReminders({ cards: [sameDay], sent: new Set(), now: early, notifications: on, locale: 'en-CA', timeZone: 'America/Toronto' });
  assert.match(result.notifications[0].title, /^Due today: /);
  // 10:00 Toronto time, due 09:00 the next day: 23 hours ahead, on the next calendar day.
  const midday = Date.parse('2026-11-23T15:00:00Z');
  const nextDay = { ...sameDay, dueAt: '2026-11-24T14:00:00Z' };
  assert.match(dueReminders({ cards: [nextDay], sent: new Set(), now: midday, notifications: on, locale: 'en-CA', timeZone: 'America/Toronto' }).notifications[0].title, /^Due tomorrow: /);
});
