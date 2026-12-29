'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { key, week, month, move, beyond, group } = require('../src/renderer/calendar-dates.js');

test('weeks start on Monday and include Sunday across year boundaries', () => {
  const dates = week(new Date(2027, 0, 3));
  assert.deepEqual(dates.map(key), [
    '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
  ]);
  assert.deepEqual(week(dates[0]), dates);
});

test('month grids cover full weeks including leap days and neighbouring months', () => {
  for (const [date, size, first, last] of [
    [new Date(2021, 1, 28), 28, '2021-02-01', '2021-02-28'],
    [new Date(2024, 1, 29), 35, '2024-01-29', '2024-03-03'],
    [new Date(2026, 2, 1), 42, '2026-02-23', '2026-04-05'],
  ]) {
    const grid = month(date).map(key);
    assert.equal(grid.length, size);
    assert.equal(grid[0], first);
    assert.equal(grid.at(-1), last);
    assert.ok(grid.includes(key(date)));
  }
});

test('period navigation clamps the day in shorter months without mutating the anchor', () => {
  const anchor = new Date(2024, 0, 31);
  const leap = move(anchor, 'month', 1);
  assert.equal(key(leap), '2024-02-29');
  assert.equal(key(move(leap, 'year', 1)), '2025-02-28');
  assert.equal(key(move(anchor, 'month', -1)), '2023-12-31');
  assert.equal(key(move(anchor, 'week', 1)), '2024-02-07');
  assert.equal(key(anchor), '2024-01-31');
});

test('local weeks and deadlines survive both clock changes and UTC midnight', (t) => {
  const before = process.env.TZ;
  process.env.TZ = 'America/Toronto';
  t.after(() => {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  });
  for (const transition of [new Date(2026, 2, 8), new Date(2026, 10, 1)]) {
    const dates = week(transition);
    assert.deepEqual(dates.map((d) => d.getDay()), [1, 2, 3, 4, 5, 6, 0]);
    assert.ok(dates.every((d) => d.getHours() === 12));
    assert.equal(key(dates.at(-1)), key(transition));
  }
  const late = { dueAt: '2026-11-01T01:15:00-05:00' };
  const early = { dueAt: '2026-11-01T01:45:00-04:00', status: 'done' };
  const prior = { dueAt: '2026-11-01T03:59:00Z' };
  const cards = Object.freeze([late, early, prior, { dueAt: null }, {}, { dueAt: 'invalid' }]);
  const grouped = group(cards);
  assert.deepEqual(grouped.get('2026-10-31'), [prior]);
  assert.deepEqual(grouped.get('2026-11-01'), [early, late]);
  assert.deepEqual(grouped.get(''), cards.slice(3));
});

test('the look-ahead limit hides only open, dated work after its last day', () => {
  const now = new Date(2027, 0, 31, 9);
  const card = (dueAt, status = 'todo') => ({ dueAt: dueAt && dueAt.toISOString(), status });
  // One month after January 31 is the last day of February, all of it.
  assert.equal(beyond(card(new Date(2027, 1, 28, 23, 59)), 1, now), false);
  assert.equal(beyond(card(new Date(2027, 2, 1, 0, 0)), 1, now), true);
  assert.equal(beyond(card(new Date(2027, 2, 1)), 2, now), false);
  assert.equal(beyond(card(new Date(2029, 0, 1)), 0, now), false);
  assert.equal(beyond(card(null), 1, now), false);
  assert.equal(beyond(card(new Date(2026, 11, 1)), 1, now), false);
  assert.equal(beyond(card(new Date(2028, 0, 1), 'done'), 1, now), false);
});
