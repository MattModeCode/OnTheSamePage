'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const layoutOf = require('../src/renderer/board-layout.js');

const NOW = Date.parse('2026-12-14T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days) => new Date(NOW + days * DAY).toISOString();
const card = (id, days, extra = {}) => ({ id, title: id, status: 'todo', dueAt: days == null ? null : at(days), lane: days != null && days > 7 ? 'later' : 'next7', ...extra });
const ids = (list) => list.map((item) => item.id);

const CARDS = [card('a', 3), card('b', 1), card('c', 5), card('x', 20), card('y', 10), card('done', 2, { status: 'done', lane: 'done' })];

test('with no layout each lane is in due order and finished tickets are left out', () => {
  const lanes = layoutOf.arrange(CARDS, layoutOf.EMPTY, NOW);
  assert.deepEqual(ids(lanes.next7), ['b', 'a', 'c']);
  assert.deepEqual(ids(lanes.later), ['y', 'x']);
});

test('a saved order is kept', () => {
  const layout = { pins: {}, order: { next7: ['c', 'a', 'b'], later: [] } };
  assert.deepEqual(ids(layoutOf.arrange(CARDS, layout, NOW).next7), ['c', 'a', 'b']);
});

test('a ticket the layout has never seen lands by its due date', () => {
  const layout = { pins: {}, order: { next7: ['c', 'a'], later: [] } };
  const lanes = layoutOf.arrange([...CARDS, card('new', 0.5)], layout, NOW);
  assert.deepEqual(ids(lanes.next7), ['new', 'b', 'c', 'a']);
});

test('moving to the other lane pins the ticket there, moving back unpins it', () => {
  const moved = layoutOf.move(layoutOf.EMPTY, CARDS, 'a', 'later', 'x', null, NOW);
  assert.equal(moved.pins.a, 'later');
  assert.deepEqual(ids(layoutOf.arrange(CARDS, moved, NOW).later), ['y', 'a', 'x']);
  const back = layoutOf.move(moved, CARDS, 'a', 'next7', null, 'c', NOW);
  assert.equal(back.pins.a, undefined);
  assert.deepEqual(ids(layoutOf.arrange(CARDS, back, NOW).next7), ['b', 'c', 'a']);
});

test('an overdue ticket ignores a Later pin', () => {
  const cards = [card('late', -1), card('x', 20)];
  const layout = { pins: { late: 'later' }, order: { next7: [], later: [] } };
  assert.deepEqual(ids(layoutOf.arrange(cards, layout, NOW).next7), ['late']);
});

test('gone and finished tickets are pruned', () => {
  const moved = layoutOf.move({ pins: { gone: 'later', done: 'later' }, order: { next7: ['gone'], later: ['done'] } }, CARDS, 'b', 'later', null, null, NOW);
  assert.deepEqual(Object.keys(moved.pins), ['b']);
  assert.ok(!moved.order.next7.includes('gone'));
  assert.ok(!moved.order.later.includes('done'));
});

test('a drop next to a visible neighbour keeps hidden tickets in place', () => {
  // Under a filter only a and c show; dropping b after c must not jump ahead of the hidden ones.
  const moved = layoutOf.move(layoutOf.EMPTY, CARDS, 'b', 'next7', null, 'c', NOW);
  assert.deepEqual(ids(layoutOf.arrange(CARDS, moved, NOW).next7), ['a', 'c', 'b']);
});

test('move never changes the layout it was given', () => {
  const layout = { pins: {}, order: { next7: ['a'], later: [] } };
  const frozen = JSON.stringify(layout);
  layoutOf.move(layout, CARDS, 'a', 'later', null, null, NOW);
  assert.equal(JSON.stringify(layout), frozen);
});

test('a damaged saved layout reads as empty', () => {
  assert.deepEqual(layoutOf.parse('not json'), layoutOf.EMPTY);
  assert.deepEqual(layoutOf.parse('{"pins":{"a":"nowhere"},"order":{"next7":[1,"b"]}}'), { pins: {}, order: { next7: ['b'], later: [] } });
});
