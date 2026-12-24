'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { decideDeadlineRun, STANDBY_WINDOW_MS } = require('../src/sync/deadline-mode.cjs');

const NOW = Date.parse('2026-11-18T12:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();
const HOUR = 60 * 60 * 1000;
const peer = (source, patch) => ({ name: 'Desk', health: { [source]: { lastOkAt: ago(HOUR), enabled: true, ...patch } } });
const decide = (extra) => decideDeadlineRun({ mode: 'standby', jobId: 'childsmath', nowMs: NOW, ...extra });

test('on always runs and off never does, whatever the peers report', () => {
  const peers = [peer('childsmath')];
  assert.equal(decide({ mode: 'on', peers }), 'run');
  assert.equal(decide({ mode: 'off', peers: [] }), 'off');
});

test('standby with no linked computers runs, as if on', () => {
  assert.equal(decide({ peers: [] }), 'run');
  assert.equal(decide({}), 'run');
});

test('standby skips while a peer synced the source within 6 hours and runs once it is older', () => {
  assert.equal(decide({ peers: [peer('childsmath', { lastOkAt: ago(STANDBY_WINDOW_MS - 1000) })] }), 'standby');
  assert.equal(decide({ peers: [peer('childsmath', { lastOkAt: ago(STANDBY_WINDOW_MS + 1000) })] }), 'run');
  assert.equal(decide({ peers: [peer('childsmath', { lastOkAt: null })] }), 'run');
  assert.equal(decide({ peers: [peer('loncapa')] }), 'run', 'another source does not count');
});

test('a peer that switched the source off does not hold this computer back', () => {
  assert.equal(decide({ peers: [peer('childsmath', { enabled: false })] }), 'run');
});

test('the Brightspace deadline pass looks at the peer Brightspace sync', () => {
  assert.equal(decide({ jobId: 'avenueDeadlines', peers: [peer('avenue')] }), 'standby');
  assert.equal(decide({ jobId: 'avenueDeadlines', peers: [peer('childsmath')] }), 'run');
});

test('standby waits while the link has not reported yet, but on and off do not', () => {
  assert.equal(decide({ peers: [], isLinkSettling: true }), 'wait');
  assert.equal(decide({ mode: 'on', isLinkSettling: true }), 'run');
});

test('an unknown job is refused', () => {
  assert.throws(() => decide({ jobId: 'echo' }), /not a deadline job/);
});

test('a peer stamp from a clock running ahead is not evidence of a recent run', () => {
  assert.equal(decide({ peers: [peer('childsmath', { lastOkAt: new Date(NOW + 3 * HOUR).toISOString() })] }), 'run');
  assert.equal(decide({ peers: [peer('childsmath', { lastOkAt: new Date(NOW + 60 * 1000).toISOString() })] }), 'standby');
});
