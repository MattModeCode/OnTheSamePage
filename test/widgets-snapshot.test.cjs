'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { buildWidget, teamIdOf } = require('../scripts/build-widget.cjs');
const { buildSnapshot, publishSnapshot, readGroupId, MAX_CARDS } = require('../src/widgets/snapshot.cjs');

const NOW = new Date('2026-12-03T12:00:00Z');
const hours = (n) => new Date(NOW.getTime() + n * 3600_000).toISOString();
const card = (id, dueAt, status = 'todo') => ({ id, course: 'PHYSICS 1D03', title: `Card ${id}`, dueAt, kind: 'assignment', source: 'avenue', status, calendarEventId: 'secret' });

test('keeps open dated cards of the next 7 days, overdue first then soonest', () => {
  const { cards } = buildSnapshot([card('c', hours(30)), card('a', hours(-5)), card('b', hours(2))], NOW);
  assert.deepEqual(cards.map((entry) => entry.id), ['a', 'b', 'c']);
});

test('leaves out done, archived, undated and later cards', () => {
  const { cards } = buildSnapshot([card('d', hours(3), 'done'), card('e', hours(3), 'archived'), card('f', null), card('g', hours(24 * 9)), card('h', hours(3))], NOW);
  assert.deepEqual(cards.map((entry) => entry.id), ['h']);
});

test('caps the list and writes only the fields the widget draws', () => {
  const many = Array.from({ length: 12 }, (_, i) => card(`k${i}`, hours(i + 1)));
  const { cards, generatedAt } = buildSnapshot(many, NOW);
  assert.equal(cards.length, MAX_CARDS);
  assert.equal(generatedAt, NOW.toISOString());
  assert.deepEqual(Object.keys(cards[0]).sort(), ['course', 'dueAt', 'id', 'kind', 'source', 'title']);
});

test('hands the helper the group id and the snapshot on stdin', async () => {
  let written = '';
  const run = (file, args, _options, done) => {
    assert.equal(file, path.join('/res', 'widget-writer'));
    assert.deepEqual(args, ['ABCDE12345.g']);
    queueMicrotask(() => done(null, '', ''));
    return { stdin: { on: () => {}, end: (text) => { written = text; } } };
  };
  await publishSnapshot('/res', 'ABCDE12345.g', buildSnapshot([card('a', hours(1))], NOW), run);
  assert.equal(JSON.parse(written).cards[0].id, 'a');
});

test('a helper failure rejects with its message', async () => {
  const run = (_file, _args, _options, done) => {
    queueMicrotask(() => done(new Error('exit 2'), '', 'No App Group container for this group id.\n'));
    return { stdin: { on: () => {}, end: () => {} } };
  };
  await assert.rejects(publishSnapshot('/res', 'g', { cards: [] }, run), /No App Group container/);
});

test('total counts every open card while the list is capped', () => {
  const many = Array.from({ length: 12 }, (_, i) => card(`k${i}`, hours(i + 1)));
  assert.equal(buildSnapshot(many, NOW).total, 12);
});

test('the Team ID is the OU of the certificate subject', () => {
  const run = (command) => (command === 'security' ? 'PEM' : 'subject=CN=Apple Development: someone (ABC123DEFG),OU=XYZ9876543,O=Someone,C=CA');
  assert.equal(teamIdOf('Apple Development: someone', run), 'XYZ9876543');
  assert.throws(() => teamIdOf('x', (command) => (command === 'security' ? 'PEM' : 'subject=CN=x')), /No Team ID/);
});

test('an ad hoc identity builds no widget', () => {
  assert.equal(buildWidget('-'), null);
});

test('group id is read only when it looks like TEAMID.name', () => {
  const read = (text) => () => text;
  assert.equal(readGroupId('/r', read('ABCDE12345.ca.example.app\n')), 'ABCDE12345.ca.example.app');
  assert.equal(readGroupId('/r', read('not a group')), null);
  assert.equal(readGroupId('/r', () => { throw new Error('missing'); }), null);
});
