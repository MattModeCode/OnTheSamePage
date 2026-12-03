'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openBoard, BoardError } = require('../src/board/store.cjs');
const { laneOf } = require('../src/board/lanes.cjs');
const { loadOrCreateToken } = require('../src/board/token.cjs');
const { createBoardApi } = require('../src/board/api.cjs');

const NOW = new Date('2026-10-28T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days) => new Date(NOW.getTime() + days * DAY).toISOString();

function board(extra) {
  let tick = 0;
  return openBoard(':memory:', { now: () => new Date(NOW.getTime() + tick++), makeId: () => `00000000-0000-4000-8000-${String(tick).padStart(12, '0')}`, ...extra });
}

const source = (overrides = {}) => ({ source: 'childsmath', sourceKey: 'cm:a5', course: 'MATH 1ZC3', title: 'Assignment 5', kind: 'assignment', dueAt: at(3), ...overrides });

test('lanes: overdue and this week come first, later work waits, finished work moves out', () => {
  assert.equal(laneOf({ status: 'todo', dueAt: at(-2) }, NOW), 'next7');
  assert.equal(laneOf({ status: 'todo', dueAt: at(7) }, NOW), 'next7');
  assert.equal(laneOf({ status: 'todo', dueAt: at(8) }, NOW), 'later');
  assert.equal(laneOf({ status: 'todo', dueAt: null }, NOW), 'next7');
  assert.equal(laneOf({ status: 'done', dueAt: at(1) }, NOW), 'done');
  assert.equal(laneOf({ status: 'archived', dueAt: at(1) }, NOW), 'archive');
});

test('a source item becomes one card, and seeing it again changes nothing', () => {
  const b = board();
  assert.equal(b.upsertFromSource(source()).change, 'created');
  assert.equal(b.upsertFromSource(source()).change, 'unchanged');
  assert.equal(b.list().length, 1);
});

test('a moved due date updates the same card instead of adding another', () => {
  const b = board();
  const { card } = b.upsertFromSource(source());
  const moved = b.upsertFromSource(source({ dueAt: at(10) }));
  assert.equal(moved.change, 'moved');
  assert.equal(moved.card.id, card.id);
  assert.equal(moved.card.dueAt, at(10));
  assert.equal(b.list().length, 1);
});

test('a date Vega set by hand survives source polls until the source reports a new date', () => {
  const b = board();
  const { card } = b.upsertFromSource(source({ dueAt: at(3) }));
  b.patch(card.id, { dueAt: at(10) });
  assert.equal(b.upsertFromSource(source({ dueAt: at(3) })).change, 'unchanged');
  assert.equal(b.get(card.id).dueAt, at(10), 'the extension holds');
  const next = b.upsertFromSource(source({ dueAt: at(5) }));
  assert.equal(next.change, 'moved');
  assert.equal(next.card.dueAt, at(5), 'a real change at the source wins and clears the hold');
  assert.equal(b.upsertFromSource(source({ dueAt: at(5) })).change, 'unchanged');
});

test('a finished card stays finished when its source shows it again', () => {
  const b = board();
  const { card } = b.upsertFromSource(source());
  b.markDone(card.id);
  b.upsertFromSource(source({ dueAt: at(4) }));
  assert.equal(b.get(card.id).status, 'done');
});

test('done cards are archived after two weeks and keep their calendar link', () => {
  let clock = NOW;
  const b = openBoard(':memory:', { now: () => clock });
  const { card } = b.upsertFromSource(source());
  b.setCalendarEvent(card.id, 'event-1');
  b.markDone(card.id);
  clock = new Date(NOW.getTime() + 13 * DAY);
  assert.equal(b.archiveStale(), 0);
  clock = new Date(NOW.getTime() + 15 * DAY);
  assert.equal(b.archiveStale(), 1);
  assert.equal(b.get(card.id).status, 'archived');
  assert.equal(b.get(card.id).calendarEventId, 'event-1');
});

test('input is validated at the edge', () => {
  const b = board();
  assert.throws(() => b.create({ title: '   ' }), BoardError);
  assert.throws(() => b.create({ title: 'x', dueAt: 'soon' }), /ISO 8601/);
  assert.throws(() => b.create({ title: 'x', kind: 'party' }), /kind must be/);
  assert.throws(() => b.patch('missing', { title: 'x' }), /No such card/);
  assert.equal(b.create({ title: 'Read ch. 4', dueAt: '2026-11-01' }).dueAt, '2026-11-01T00:00:00.000Z');
});

test('the token is created once and kept private', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-token-'));
  const first = loadOrCreateToken(directory);
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(loadOrCreateToken(directory), first);
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(directory, 'api-token')).mode & 0o777, 0o600);
});

async function withApi(run, hooks = []) {
  const b = board();
  const token = 'a'.repeat(64);
  const api = createBoardApi({ board: b, token, port: 0, now: () => NOW, onChange: async (card, change) => { hooks.push([card.id, change]); } });
  const port = await api.listen();
  const call = (method, route, body, headers = {}) => fetch(`http://127.0.0.1:${port}${route}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  try { await run({ call, b, port }); } finally { await api.close(); }
}

test('the API refuses requests without the token or from another host', async () => {
  await withApi(async ({ call, port }) => {
    assert.equal((await call('GET', '/cards', undefined, { authorization: 'Bearer nope' })).status, 401);
    assert.equal((await call('GET', '/cards', undefined, { authorization: '' })).status, 401);
    // fetch will not let a caller set Host, so a raw request stands in for a rebinding page.
    const status = await new Promise((resolve) => {
      require('node:http').get({ host: '127.0.0.1', port, path: '/cards', headers: { host: `evil.example:${port}`, authorization: `Bearer ${'a'.repeat(64)}` } }, (response) => { response.resume(); resolve(response.statusCode); });
    });
    assert.equal(status, 403);
    assert.equal((await call('GET', '/cards')).status, 200);
  });
});

test('Vega can add, list, change and finish a card', async () => {
  const hooks = [];
  await withApi(async ({ call }) => {
    const created = await (await call('POST', '/cards', { title: 'Lab report', course: 'PHYSICS 1D03', dueAt: at(2), kind: 'lab' })).json();
    assert.equal(created.card.lane, 'next7');
    const id = created.card.id;
    const moved = await (await call('PATCH', `/cards/${id}`, { dueAt: at(20) })).json();
    assert.equal(moved.card.lane, 'later');
    const listed = await (await call('GET', '/cards?lane=later')).json();
    assert.deepEqual(listed.cards.map((card) => card.id), [id]);
    const done = await (await call('POST', `/cards/${id}/done`)).json();
    assert.equal(done.card.status, 'done');
    assert.equal((await call('POST', '/cards/00000000-0000-4000-8000-ffffffffffff/done')).status, 404);
    assert.equal((await call('POST', '/cards', { title: '' })).status, 400);
    assert.equal((await call('POST', '/cards', 'not json')).status, 400);
  }, hooks);
  assert.deepEqual(hooks.map(([, change]) => change), ['created', 'edited', 'done']);
});

test('a failing calendar hook does not fail the request', async () => {
  const b = board();
  const api = createBoardApi({ board: b, token: 'b'.repeat(64), port: 0, onChange: async () => { throw new Error('calendar offline'); } });
  const port = await api.listen();
  const quiet = console.error;
  console.error = () => {};
  try {
    const response = await fetch(`http://127.0.0.1:${port}/cards`, { method: 'POST', headers: { authorization: `Bearer ${'b'.repeat(64)}` }, body: JSON.stringify({ title: 'x' }) });
    assert.equal(response.status, 201);
  } finally { console.error = quiet; await api.close(); }
});

test('the API refuses a title or date that is not text, and an unknown status', async () => {
  await withApi(async ({ call }) => {
    assert.equal((await call('POST', '/cards', { title: { a: 1 } })).status, 400);
    assert.equal((await call('POST', '/cards', { title: 'x', dueAt: 5 })).status, 400);
    assert.equal((await call('POST', '/cards', { title: 'x', dueAt: '275760-09-13T00:00:00.000Z' })).status, 400);
    assert.equal((await call('GET', '/cards?status=zzz')).status, 400);
  });
});

test('POST /sync/:source asks for a sync: 202 when accepted, 400 for an unknown source, 409 when it is off, 401 without the token', async () => {
  const token = 'd'.repeat(64);
  const asked = [];
  const api = createBoardApi({
    board: board(), token, port: 0, onSyncRequest: (source) => { asked.push(source); }, isSourceEnabled: (source) => source !== 'echo',
  });
  const port = await api.listen();
  const post = (route, headers = { authorization: `Bearer ${token}` }) => fetch(`http://127.0.0.1:${port}${route}`, { method: 'POST', headers });
  try {
    const accepted = await post('/sync/childsmath');
    assert.equal(accepted.status, 202);
    assert.deepEqual(await accepted.json(), { accepted: true, source: 'childsmath' });
    assert.equal((await post('/sync/nowhere')).status, 400);
    assert.equal((await post('/sync/__proto__')).status, 400);
    assert.equal((await post('/sync/echo')).status, 409);
    assert.equal((await post('/sync/avenue', {})).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/sync/avenue`, { headers: { authorization: `Bearer ${token}` } })).status, 404, 'only POST');
    assert.equal((await post('/sync/childsmath')).status, 429, 'a repeat inside the cooldown is refused');
    assert.deepEqual(asked, ['childsmath'], 'refused requests start nothing');
  } finally { await api.close(); }
});

test('without an onSyncRequest hook the sync route does not exist', async () => {
  await withApi(async ({ call }) => { assert.equal((await call('POST', '/sync/avenue')).status, 404); });
});
