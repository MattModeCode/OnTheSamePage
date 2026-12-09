'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveStops, placePopover } = require('../src/renderer/tour.js');

const header = '[data-view="board"] > .page-head';
const ticket = '[data-view="board"] .column .ticket';
const activity = '.rail-nav button[data-page="activity"]';
const settings = '.rail-nav button[data-page="settings"]';
const resolve = (...visible) => resolveStops((selector) => visible.find((target) => target === selector));
const targets = (...visible) => resolve(...visible).map((stop) => stop.target);

test('tour resolves four stops in order, preferring a ticket and the new Add button', () => {
  assert.deepEqual(
    targets(settings, '#add-toggle', '#board > .column', '#add-menu-button', ticket, activity, header),
    [header, ticket, '#add-menu-button', settings],
  );
});

test('tour falls back to a column and the current Add control, skipping unavailable stops', () => {
  assert.deepEqual(targets('#board > .column', '#add-toggle', settings), ['#board > .column', '#add-toggle', settings]);
  assert.deepEqual(targets('#done-view > .column'), ['#done-view > .column']);
  assert.deepEqual(resolve(activity), []);
  assert.deepEqual(targets(), []);
});

test('the Activity tour stop is available when the feature is enabled', () => {
  assert.deepEqual(resolveStops((selector) => selector === activity && activity, true).map((stop) => stop.target), [activity]);
});

const panel = { width: 320, height: 160 };
const viewport = { width: 1200, height: 760 };

test('popover places by a rail stop and below the Add control', () => {
  assert.deepEqual(placePopover({ left: 4, top: 138, right: 72, bottom: 198 }, panel, viewport), { left: 88, top: 138 });
  assert.deepEqual(placePopover({ left: 1086, top: 20, right: 1180, bottom: 60 }, panel, viewport, true), { left: 860, top: 76 });
});

test('popover flips when needed and clamps to a narrow viewport', () => {
  assert.deepEqual(placePopover({ left: 930, top: 675, right: 1100, bottom: 730 }, panel, viewport, true), { left: 594, top: 588 });
  assert.deepEqual(
    placePopover({ left: 20, top: 20, right: 260, bottom: 60 }, { width: 256, height: 160 }, { width: 280, height: 320 }),
    { left: 12, top: 76 },
  );
});
