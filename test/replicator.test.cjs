'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openBoard } = require('../src/board/store.cjs');
const { cardIdFor } = require('../src/board/card-id.cjs');
const { createReplicator, POLL_MS, FAST_POLL_MS, PUSH_DEBOUNCE_MS, MAX_BACKOFF_MS, MAX_PEER_FILES_PER_PULL, MAX_NEW_CARDS_PER_PEER_PULL } = require('../src/replica/replicator.cjs');
const { RemoteAuthError, RemoteNetworkError } = require('../src/replica/remote-github.cjs');
const { winnerId } = require('../src/replica/clash.cjs');
const { buildStatus } = require('../src/replica/status.cjs');
const { buildReplica, serializeReplica } = require('../src/replica/replica-file.cjs');

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

// Time moves only when a test says so; every board write gets a later instant than the last.
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 10, 1, 0, 0, (tick += 1)));
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ots-replica-'));

function memoryRemote() {
  const files = new Map();
  let counter = 0;
  const calls = { list: 0, read: 0, write: 0 };
  const hooks = { fail: null };
  const guard = () => { if (hooks.fail) throw hooks.fail; };
  return {
    files, calls, hooks,
    async listDevices() { guard(); calls.list += 1; return { files: [...files].map(([id, f]) => ({ id, sha: f.sha })), unchanged: false }; },
    async readDevice(id) { guard(); calls.read += 1; const f = files.get(id); return f ? { text: f.text, sha: f.sha } : null; },
    async writeDevice(id, text) { guard(); calls.write += 1; counter += 1; files.set(id, { text, sha: `s${counter}` }); return { sha: `s${counter}` }; },
  };
}

function fakeTimers() {
  const pending = [];
  return {
    pending,
    setTimer: (fn, ms) => { const handle = { fn, ms, live: true }; pending.push(handle); return handle; },
    clearTimer: (handle) => { if (handle) handle.live = false; },
    live: () => pending.filter((h) => h.live),
    // Fires the live timer with this delay and waits for the replicator to settle.
    async fire(ms) {
      const handle = pending.find((h) => h.live && h.ms === ms);
      assert.ok(handle, `no live timer for ${ms} ms (have ${pending.filter((h) => h.live).map((h) => h.ms)})`);
      handle.live = false;
      handle.fn();
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

function device(remote, id, name, extra = {}) {
  const dir = tempDir();
  const now = extra.now ?? clock;
  const board = openBoard(path.join(dir, 'board.db'), { deviceId: id, now });
  const timers = fakeTimers();
  const applied = [];
  const orphans = [];
  const requests = [];
  const logs = [];
  const replicator = createReplicator({
    board, remote, deviceId: id, getInfo: () => ({ name, platform: 'test' }), getLocal: extra.getLocal,
    onApplied: (ids, more) => { applied.push(ids); orphans.push(...(more?.orphanedEventIds ?? [])); },
    onRequest: (r) => requests.push(r), now, setTimer: timers.setTimer, clearTimer: timers.clearTimer,
    randomId: extra.randomId, log: (message) => logs.push(message),
    ...(extra.signIns ? { loadSignIns: extra.signIns.load, saveSignIns: extra.signIns.save } : {}),
  });
  return { id, name, board, timers, replicator, applied, orphans, requests, logs, dir };
}

const ingest = (board, key = 'avenue:a1', title = 'Essay') => board.upsertFromSource({ source: 'avenue', sourceKey: key, course: 'ENG', title, kind: 'assignment', dueAt: '2026-12-01T12:00:00.000Z' }).card;

test('two computers converge: a finish on A reaches B and survives B ingesting again', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  const b = device(remote, B, 'Mac');
  const card = ingest(a.board);
  await a.replicator.start();
  await b.replicator.start();
  assert.equal(b.board.get(card.id).status, 'todo');
  a.board.markDone(card.id);
  a.replicator.notifyChange();
  await a.timers.fire(PUSH_DEBOUNCE_MS);
  await b.replicator.syncNow();
  assert.equal(b.board.get(card.id).status, 'done');
  assert.equal(b.board.get(card.id).doneBy, 'user');
  ingest(b.board);
  assert.equal(b.board.get(card.id).status, 'done');
  await b.replicator.syncNow();
  await a.replicator.syncNow();
  assert.equal(a.board.get(card.id).status, 'done');
  assert.deepEqual(a.board.list().map((c) => c.id), b.board.list().map((c) => c.id));
  assert.ok(b.applied.length > 0);
});

test('the replica holds no calendar link, and the receiver keeps its own', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  const b = device(remote, B, 'Mac');
  const card = ingest(a.board);
  a.board.setCalendarEvent(card.id, 'EVENT-A');
  await a.replicator.start();
  assert.ok(!remote.files.get(A).text.includes('EVENT-A'));
  b.board.upsertFromSource({ source: 'avenue', sourceKey: 'avenue:a1', course: 'ENG', title: 'Essay', kind: 'assignment', dueAt: '2026-12-01T12:00:00.000Z' });
  b.board.setCalendarEvent(card.id, 'EVENT-B');
  await b.replicator.start();
  assert.equal(b.board.get(card.id).calendarEventId, 'EVENT-B');
});

test('first link: a computer with an empty board pulls before it pushes', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  ingest(a.board);
  await a.replicator.start();
  const b = device(remote, B, 'Mac');
  await b.replicator.start();
  assert.equal(b.board.list().length, 1);
  const order = [];
  const wrapped = { ...remote, listDevices: (...x) => { order.push('list'); return remote.listDevices(...x); }, writeDevice: (...x) => { order.push('write'); return remote.writeDevice(...x); } };
  const c = device(wrapped, C, 'Laptop');
  await c.replicator.start();
  assert.deepEqual(order.slice(0, 2), ['list', 'write']);
  assert.equal(c.board.list().length, 1);
});

test('no push happens when the first pull fails', async () => {
  const remote = memoryRemote();
  remote.hooks.fail = new RemoteNetworkError('down');
  const a = device(remote, A, 'Desk');
  await a.replicator.start();
  assert.equal(remote.calls.write, 0);
  assert.equal(a.replicator.status().state, 'error');
});

test('changes within the debounce window go out as one push', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  await a.replicator.start();
  const before = remote.calls.write;
  ingest(a.board, 'k1', 'One');
  a.replicator.notifyChange();
  ingest(a.board, 'k2', 'Two');
  a.replicator.notifyChange();
  assert.equal(a.timers.live().filter((h) => h.ms === PUSH_DEBOUNCE_MS).length, 1);
  await a.timers.fire(PUSH_DEBOUNCE_MS);
  assert.equal(remote.calls.write, before + 1);
  assert.equal(JSON.parse(remote.files.get(A).text).cards.length, 2);
});

test('an unchanged board is not pushed again on the next poll', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  ingest(a.board);
  await a.replicator.start();
  const writes = remote.calls.write;
  await a.timers.fire(POLL_MS);
  assert.equal(remote.calls.write, writes);
});

test('polls every 15 s, or every 3 s on fast poll', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  await a.replicator.start();
  assert.equal(a.timers.live().at(-1).ms, POLL_MS);
  a.replicator.setFastPoll(true);
  assert.equal(a.timers.live().at(-1).ms, FAST_POLL_MS);
  await a.timers.fire(FAST_POLL_MS);
  assert.equal(a.timers.live().at(-1).ms, FAST_POLL_MS);
  a.replicator.setFastPoll(false);
  assert.equal(a.timers.live().at(-1).ms, POLL_MS);
});

test('errors back off exponentially up to five minutes, then recover', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  remote.hooks.fail = new RemoteNetworkError('down');
  await a.replicator.start();
  const delays = [a.timers.live().at(-1).ms];
  for (let i = 0; i < 8; i += 1) { await a.timers.fire(delays.at(-1)); delays.push(a.timers.live().at(-1).ms); }
  assert.equal(delays[0], POLL_MS * 2);
  assert.equal(delays[1], POLL_MS * 4);
  assert.equal(delays.at(-1), MAX_BACKOFF_MS);
  assert.ok(delays.every((d, i) => i === 0 || d >= delays[i - 1]));
  remote.hooks.fail = null;
  await a.timers.fire(MAX_BACKOFF_MS);
  assert.equal(a.replicator.status().state, 'ok');
  assert.equal(a.timers.live().at(-1).ms, POLL_MS);
});

test('a bad token reports the auth state and waits the full backoff; a rate limit honours its hint', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  remote.hooks.fail = new RemoteAuthError('no');
  await a.replicator.start();
  assert.equal(a.replicator.status().state, 'auth');
  assert.equal(a.timers.live().at(-1).ms, MAX_BACKOFF_MS);
  const b = device(remote, B, 'Mac');
  remote.hooks.fail = Object.assign(new Error('limit'), { name: 'RemoteRateLimitError', backoffMs: 200000 });
  await b.replicator.start();
  assert.equal(b.timers.live().at(-1).ms, 200000);
  assert.equal(b.replicator.status().state, 'error');
});

test('stop cancels timers and reports off', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  await a.replicator.start();
  await a.replicator.stop();
  assert.equal(a.timers.live().length, 0);
  assert.equal(a.replicator.status().state, 'off');
});

test('peers report health, banner and requests; each request is handled once and only when fresh', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk', {
    getLocal: () => ({ health: { avenue: { lastOkAt: '2026-11-01T00:00:00Z', lastAttemptAt: '2026-11-01T00:00:00Z', lastError: '', auth: 'signed-in' } }, banner: { site: 'avenue', mfaNumber: '42', at: '2026-11-01T00:00:00Z' } }),
    randomId: () => 'req-1',
  });
  const b = device(remote, B, 'Mac');
  await a.replicator.start();
  await b.replicator.start();
  a.replicator.requestSync('avenue');
  await a.timers.fire(PUSH_DEBOUNCE_MS);
  await b.replicator.syncNow();
  assert.deepEqual(b.replicator.peers().map((p) => [p.name, p.banner.mfaNumber, p.health.avenue.auth]), [['Desk', '42', 'signed-in']]);
  assert.equal(b.requests.length, 1);
  assert.equal(b.requests[0].site, 'avenue');
  assert.equal(b.requests[0].from.name, 'Desk');
  await b.replicator.syncNow();
  await b.replicator.syncNow();
  assert.equal(b.requests.length, 1);
});

test('a request addressed to another computer is ignored', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  const b = device(remote, B, 'Mac');
  await a.replicator.start();
  a.replicator.requestSync('avenue', C);
  await a.timers.fire(PUSH_DEBOUNCE_MS);
  await b.replicator.start();
  assert.equal(b.requests.length, 0);
});

test('a stale file or card that the board rejects does not stop the rest', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  const good = ingest(a.board);
  const file = buildReplica({ deviceId: B, name: 'Bad', platform: 'x', cards: a.board.list() });
  const tooLong = { ...file.cards[0], id: 'zzzz', sourceKey: 'avenue:other', title: 'x'.repeat(500) };
  remote.files.set(B, { sha: 'sB', text: serializeReplica({ ...file, cards: [tooLong, file.cards[0]] }) });
  remote.files.set(C, { sha: 'sC', text: '{broken' });
  const c = device(remote, '12345678-1234-4234-8234-123456789012', 'Third');
  await c.replicator.start();
  assert.ok(c.board.get(good.id));
  assert.ok(!c.board.get('zzzz'));
});

// A card as another computer would publish it, planted straight into a board.
const planted = (id, key, overrides = {}) => ({
  id, source: 'avenue', sourceKey: key, course: 'ENG', title: 'Essay', kind: 'assignment', url: null, dueAt: null, sourceDueAt: null,
  duePinned: false, status: 'todo', doneBy: null, doneAt: null, progressDone: null, progressTotal: null, submittedAt: null,
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z',
  stamps: Object.fromEntries(['status', 'due', 'content', 'progress'].map((g) => [g, { at: '2026-11-01T00:00:00.000Z', by: A, origin: 'source' }])),
  ...overrides,
});
const TWIN = '00000000-0000-4000-8000-000000000001';

test('two cards for one deadline settle on the deterministic id and keep the finish', async () => {
  const remote = memoryRemote();
  const key = 'avenue:dup';
  const deterministic = cardIdFor(key);
  const a = device(remote, A, 'Desk');
  const b = device(remote, B, 'Mac');
  a.board.applyReplica([planted(TWIN, key)]);
  b.board.applyReplica([planted(deterministic, key, {
    status: 'done', doneBy: 'user', doneAt: '2026-11-03T00:00:00.000Z',
    stamps: { ...planted('x', key).stamps, status: { at: '2026-11-03T00:00:00.000Z', by: B, origin: 'user' } },
  })]);
  await a.replicator.start();
  await b.replicator.start();
  await a.replicator.syncNow();
  await b.replicator.syncNow();
  assert.deepEqual(a.board.list().map((c) => c.id), [deterministic]);
  assert.equal(a.board.get(deterministic).status, 'done');
  assert.deepEqual(b.board.list().map((c) => c.id), [deterministic]);
});

test('winnerId prefers the deterministic id, else the smaller', () => {
  const id = cardIdFor('k');
  assert.equal(winnerId('k', 'zzz', id), id);
  assert.equal(winnerId('k', id, 'aaa'), id);
  assert.equal(winnerId('k', 'bbb', 'aaa'), 'aaa');
});

test('resolveKeyClash keeps the survivor, merges a newer finish and moves the calendar link', () => {
  const board = openBoard(path.join(tempDir(), 'b.db'), { deviceId: A, now: clock });
  const key = 'avenue:clash';
  const loserId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  board.applyReplica([planted(loserId, key)]);
  board.setCalendarEvent(loserId, 'EVT');
  const finished = planted(TWIN, key, {
    status: 'done', doneBy: 'user', doneAt: '2030-01-01T00:00:00.000Z',
    stamps: { ...planted('x', key).stamps, status: { at: '2030-01-01T00:00:00.000Z', by: B, origin: 'user' } },
  });
  const outcome = board.resolveKeyClash(finished);
  assert.equal(outcome.winnerId, TWIN);
  assert.equal(outcome.removedId, loserId);
  assert.ok(!board.get(loserId));
  const survivor = board.get(TWIN);
  assert.equal(survivor.status, 'done');
  assert.equal(survivor.calendarEventId, 'EVT');
  assert.equal(board.list().length, 1);
});

test('resolveKeyClash folds a newer finish on the losing remote into the local survivor', () => {
  const board = openBoard(path.join(tempDir(), 'b.db'), { deviceId: A, now: clock });
  const key = 'avenue:clash2';
  board.applyReplica([planted(TWIN, key)]);
  const loser = planted('ffffffff-ffff-4fff-8fff-ffffffffffff', key, {
    status: 'done', doneBy: 'user', doneAt: '2030-01-01T00:00:00.000Z',
    stamps: { ...planted('x', key).stamps, status: { at: '2030-01-01T00:00:00.000Z', by: B, origin: 'user' } },
  });
  const outcome = board.resolveKeyClash(loser);
  assert.deepEqual([outcome.winnerId, outcome.removedId], [TWIN, loser.id]);
  assert.equal(board.get(TWIN).status, 'done');
  assert.equal(board.list().length, 1);
});

test('/status merges local health with peers: newest lastOkAt wins and names its computer', () => {
  const health = (ok, attempt, error = '', auth = 'signed-in') => ({ lastOkAt: ok, lastAttemptAt: attempt, lastError: error, auth });
  const status = buildStatus({
    device: { id: A, name: 'Desk', platform: 'win32' }, now: new Date('2026-11-02T00:00:00Z'),
    localHealth: { avenue: health('2026-11-01T10:00:00.000Z', '2026-11-01T12:00:00.000Z', 'timeout', 'signed-out'), echo: health(null, null, '', 'unknown') },
    peers: [{ name: 'Mac', health: { avenue: health('2026-11-01T11:00:00.000Z', '2026-11-01T11:00:00.000Z'), loncapa: health(null, '2026-11-01T09:00:00.000Z', 'down', 'blocked') } }],
  });
  assert.deepEqual(status.device, { id: A, name: 'Desk', platform: 'win32' });
  assert.equal(status.generatedAt, '2026-11-02T00:00:00.000Z');
  assert.deepEqual(status.sources.avenue, {
    state: 'idle', lastOkAt: '2026-11-01T11:00:00.000Z', lastAttemptAt: '2026-11-01T12:00:00.000Z', lastError: '', auth: 'signed-in', syncedBy: 'Mac',
  });
  assert.equal(status.sources.echo.state, 'never');
  assert.equal(status.sources.echo.syncedBy, null);
  assert.equal(status.sources.loncapa.state, 'error');
  assert.equal(status.sources.loncapa.auth, 'blocked');
  assert.equal(status.sources.childsmath.state, 'disabled', 'a source no computer reports is present and disabled');
});

test('/status reports disabled and running from every computer', () => {
  const entry = (patch) => ({ lastOkAt: '2026-11-01T10:00:00.000Z', lastAttemptAt: '2026-11-01T10:00:00.000Z', lastError: '', auth: 'signed-in', enabled: true, running: false, ...patch });
  const status = buildStatus({
    device: { id: A, name: 'Desk', platform: 'win32' }, now: new Date('2026-11-01T10:30:00.000Z'),
    localHealth: { avenue: entry({ running: true }), echo: entry({ enabled: false }), childsmath: entry({ enabled: false }), loncapa: entry({}) },
    peers: [{ name: 'Mac', health: { echo: entry({ enabled: false }), childsmath: entry({ enabled: true, lastError: 'down' }) } }],
  });
  assert.deepEqual(Object.keys(status.sources).sort(), ['avenue', 'childsmath', 'echo', 'loncapa']);
  assert.equal(status.sources.avenue.state, 'running');
  assert.equal(status.sources.echo.state, 'disabled');
  assert.equal(status.sources.childsmath.state, 'error', 'enabled on one computer is enough');
  assert.equal(status.sources.loncapa.state, 'idle');
});

test('/status ignores a run that started longer ago than its job time limit', () => {
  const entry = (patch) => ({ lastOkAt: '2026-11-01T00:00:00.000Z', lastAttemptAt: '2026-11-01T00:00:00.000Z', lastError: '', auth: 'signed-in', enabled: true, running: false, ...patch });
  const status = buildStatus({
    device: { id: A, name: 'Desk', platform: 'win32' }, now: new Date('2026-11-01T07:00:00.000Z'),
    localHealth: { avenue: entry({ lastAttemptAt: '2026-11-01T06:00:00.000Z', lastError: 'timeout' }), loncapa: entry({ running: true, lastAttemptAt: '2026-11-01T06:45:00.000Z' }) },
    peers: [{ name: 'Mac', health: { avenue: entry({ running: true, lastOkAt: '2026-11-01T00:30:00.000Z', lastAttemptAt: '2026-11-01T00:30:00.000Z' }) } }],
  });
  assert.equal(status.sources.avenue.state, 'idle', 'the Mac run from 6.5 h ago is past the 6 h limit');
  assert.equal(status.sources.loncapa.state, 'running', 'a run started 15 min ago is live');
});

test('/status reports standby for this computer only, below disabled, running and error and above never and idle', () => {
  const entry = (patch) => ({ lastOkAt: '2026-11-01T10:00:00.000Z', lastAttemptAt: '2026-11-01T10:00:00.000Z', lastError: '', auth: 'signed-in', enabled: true, running: false, standby: false, ...patch });
  const base = { device: { id: A, name: 'Mac', platform: 'darwin' }, now: new Date('2026-11-01T11:00:00.000Z') };
  const state = (local, peer, site = 'childsmath') => buildStatus({ ...base, localHealth: { [site]: local }, peers: peer ? [{ name: 'Desk', health: { [site]: peer } }] : [] }).sources[site].state;
  assert.equal(state(entry({ standby: true }), entry({})), 'standby');
  assert.equal(state(entry({ standby: true, lastOkAt: null }), null), 'standby', 'standby beats never');
  assert.equal(state(entry({ standby: true, enabled: false }), null), 'disabled', 'disabled beats standby');
  assert.equal(state(entry({ standby: true, running: true, lastAttemptAt: '2026-11-01T10:50:00.000Z' }), null), 'running', 'running beats standby');
  assert.equal(state(entry({ standby: true, lastError: 'down' }), null), 'error', 'error beats standby');
  assert.equal(state(entry({}), entry({ standby: true })), 'idle', 'a peer on standby does not change this computer');
  const onPeer = buildStatus({ ...base, localHealth: { loncapa: entry({}) }, peers: [{ name: 'Mac', health: { loncapa: entry({ standby: true }) } }] });
  assert.equal(onPeer.sources.loncapa.state, 'idle');
});

test('GET /status on the local API serves the merged status behind the token', async () => {
  const { createBoardApi } = require('../src/board/api.cjs');
  const token = 'c'.repeat(64);
  const board = openBoard(':memory:', { deviceId: A });
  const api = createBoardApi({
    board, token, port: 0,
    getStatus: () => buildStatus({ device: { id: A, name: 'Desk', platform: 'win32' }, localHealth: { avenue: { lastOkAt: null, lastAttemptAt: null, lastError: '', auth: 'unknown' } } }),
  });
  const port = await api.listen();
  try {
    assert.equal((await fetch(`http://127.0.0.1:${port}/status`)).status, 401);
    const body = await (await fetch(`http://127.0.0.1:${port}/status`, { headers: { authorization: `Bearer ${token}` } })).json();
    assert.equal(body.device.name, 'Desk');
    assert.equal(body.sources.avenue.state, 'never');
  } finally { await api.close(); }
});

test('resolveKeyClash lets the merge tiers decide: a newer system archive on the loser beats a source todo', () => {
  const board = openBoard(path.join(tempDir(), 'b.db'), { deviceId: A, now: clock });
  const key = 'avenue:clash3';
  board.applyReplica([planted(TWIN, key)]);
  const loser = planted('ffffffff-ffff-4fff-8fff-ffffffffffff', key, {
    status: 'archived', stamps: { ...planted('x', key).stamps, status: { at: '2026-11-02T00:00:00.000Z', by: B, origin: 'system' } },
  });
  board.resolveKeyClash(loser);
  assert.equal(board.get(TWIN).status, 'archived');
  assert.equal(board.list().length, 1);
});

test('duplicate merging picks the same survivor on both computers, whichever holds a calendar link', () => {
  const { mergeDuplicates } = require('../src/board/dedupe.cjs');
  const keyA = 'avenue:dupA';
  const keyB = 'avenue:dupB';
  const due = '2026-12-01T12:00:00.000Z';
  const cards = [planted(cardIdFor(keyA), keyA, { dueAt: due }), planted(cardIdFor(keyB), keyB, { dueAt: due })];
  const mac = openBoard(path.join(tempDir(), 'mac.db'), { deviceId: A, now: clock });
  const pc = openBoard(path.join(tempDir(), 'pc.db'), { deviceId: B, now: clock });
  mac.applyReplica(cards);
  pc.applyReplica(cards);
  const [first, second] = cards.map((c) => c.id).sort();
  const survivorId = [cardIdFor(keyA), cardIdFor(keyB)].sort()[0];
  const other = survivorId === first ? second : first;
  mac.setCalendarEvent(other, 'EVT-MAC');
  mergeDuplicates(mac);
  mergeDuplicates(pc);
  const open = (b) => b.list().filter((c) => c.status !== 'archived').map((c) => c.id);
  assert.deepEqual(open(mac), [survivorId]);
  assert.deepEqual(open(pc), [survivorId]);
  assert.equal(mac.get(survivorId).calendarEventId, 'EVT-MAC');
  // A merge round: each applies the other's cards.
  mac.applyReplica(pc.list().map((c) => buildReplica({ deviceId: B, name: 'x', platform: 'x', cards: [c] }).cards[0]));
  pc.applyReplica(mac.list().map((c) => buildReplica({ deviceId: A, name: 'x', platform: 'x', cards: [c] }).cards[0]));
  assert.deepEqual(open(mac), [survivorId]);
  assert.deepEqual(open(pc), [survivorId]);
});

test('a rekey from another computer never deletes a different local card', () => {
  const board = openBoard(path.join(tempDir(), 'b.db'), { deviceId: A, now: clock });
  const r = '00000000-0000-4000-8000-0000000000aa';
  const l = '00000000-0000-4000-8000-0000000000bb';
  board.applyReplica([planted(r, 'avenue:old'), planted(l, 'avenue:new')]);
  board.markDone(l);
  board.setCalendarEvent(l, 'EVT-L');
  // The other computer rekeyed R onto the key that L holds here.
  const rekeyed = planted(r, 'avenue:new', { stamps: { ...planted('x', 'k').stamps, content: { at: '2026-11-05T00:00:00.000Z', by: B, origin: 'source' } } });
  const outcome = board.applyReplica([rekeyed]);
  assert.deepEqual(outcome.skippedIds, [r]);
  assert.equal(board.list().length, 2);
  const settled = board.resolveKeyClash(rekeyed);
  assert.equal(settled.winnerId, r);
  assert.equal(settled.removedId, l);
  assert.equal(board.list().length, 1);
  const kept = board.get(r);
  assert.equal(kept.sourceKey, 'avenue:new');
  assert.equal(kept.status, 'done');
  assert.equal(kept.calendarEventId, 'EVT-L');
});

// ---- Review fixes: key clashes merge every group by the tier rules ----

const RANDOM = '00000000-aaaa-4aaa-8aaa-aaaaaaaaaaa0';
const stampsAt = (at, by, origin) => Object.fromEntries(['status', 'due', 'content', 'progress'].map((g) => [g, { at, by, origin }]));
const OLD = '2026-10-20T00:00:00.000Z';
const finishedOn = (id, key, patch = {}) => planted(id, key, {
  status: 'done', doneBy: 'user', doneAt: OLD, createdAt: OLD, updatedAt: OLD,
  stamps: { ...stampsAt(OLD, B, 'source'), status: { at: OLD, by: B, origin: 'user' } }, ...patch,
});

async function settle(...devices) {
  for (let round = 0; round < 2; round += 1) for (const d of devices) await d.replicator.syncNow();
}

const only = (board) => board.list().map((c) => [c.id, c.status, c.doneBy]);

test('a fresh crawl never reopens a card finished on the other computer when the finished card loses the clash', async () => {
  // The scratch reproduction: the Mac finished the card under an old random id; the PC then crawled it fresh,
  // under the deterministic id, with source stamps newer than the finish.
  const remote = memoryRemote();
  const key = 'avenue:clash-a';
  const pc = device(remote, A, 'PC');
  const mac = device(remote, B, 'Mac');
  mac.board.applyReplica([finishedOn(RANDOM, key)]);
  ingest(pc.board, key);
  assert.equal(pc.board.get(cardIdFor(key)).stamps.status.origin, 'source');
  await pc.replicator.start();
  await mac.replicator.start();
  await settle(pc, mac);
  assert.deepEqual(only(pc.board), [[cardIdFor(key), 'done', 'user']]);
  assert.deepEqual(only(mac.board), [[cardIdFor(key), 'done', 'user']]);
});

test('a fresh crawl never reopens a finished card when the crawled card loses the clash', async () => {
  const remote = memoryRemote();
  const key = 'avenue:clash-b';
  const pc = device(remote, A, 'PC');
  const mac = device(remote, B, 'Mac');
  mac.board.applyReplica([finishedOn(cardIdFor(key), key)]);
  pc.board.applyReplica([planted(RANDOM, key, { stamps: stampsAt('2026-11-01T00:00:00.000Z', A, 'source') })]);
  await pc.replicator.start();
  await mac.replicator.start();
  await settle(pc, mac);
  assert.deepEqual(only(pc.board), [[cardIdFor(key), 'done', 'user']]);
  assert.deepEqual(only(mac.board), [[cardIdFor(key), 'done', 'user']]);
});

test('an archived finish survives a fresh crawl through a key clash, on both computers', async () => {
  const remote = memoryRemote();
  const key = 'avenue:clash-c';
  const pc = device(remote, A, 'PC');
  const mac = device(remote, B, 'Mac');
  mac.board.applyReplica([finishedOn(RANDOM, key, {
    status: 'archived', stamps: { ...stampsAt(OLD, B, 'source'), status: { at: '2026-10-25T00:00:00.000Z', by: B, origin: 'system' } },
  })]);
  ingest(pc.board, key);
  await pc.replicator.start();
  await mac.replicator.start();
  await settle(pc, mac);
  assert.deepEqual(only(pc.board), [[cardIdFor(key), 'archived', 'user']]);
  assert.deepEqual(only(mac.board), [[cardIdFor(key), 'archived', 'user']]);
});

test('a pinned due date and a title edit on the losing card survive the clash', async () => {
  // The edits are newer than the crawl. An older pin would lose to a newer source stamp, as in any merge.
  const remote = memoryRemote();
  const key = 'avenue:clash-d';
  const pc = device(remote, A, 'PC');
  const mac = device(remote, B, 'Mac');
  ingest(pc.board, key);
  const edited = '2026-11-05T00:00:00.000Z';
  mac.board.applyReplica([planted(RANDOM, key, {
    title: 'Essay (extended)', dueAt: '2026-12-08T12:00:00.000Z', sourceDueAt: '2026-12-01T12:00:00.000Z', duePinned: true,
    stamps: { ...stampsAt('2026-10-20T00:00:00.000Z', B, 'source'), due: { at: edited, by: B, origin: 'user' }, content: { at: edited, by: B, origin: 'user' } },
  })]);
  await pc.replicator.start();
  await mac.replicator.start();
  await settle(pc, mac);
  for (const board of [pc.board, mac.board]) {
    const [card] = board.list();
    assert.equal(board.list().length, 1);
    assert.deepEqual([card.id, card.title, card.dueAt, card.duePinned], [cardIdFor(key), 'Essay (extended)', '2026-12-08T12:00:00.000Z', true]);
  }
});

test('resolveKeyClash run again with nothing new changes nothing', () => {
  const board = openBoard(path.join(tempDir(), 'b.db'), { deviceId: A, now: clock });
  const key = 'avenue:clash-e';
  board.applyReplica([planted(cardIdFor(key), key)]);
  const loser = planted(RANDOM, key, { title: 'Renamed', stamps: { ...planted('x', key).stamps, content: { at: '2026-11-01T00:00:01.000Z', by: B, origin: 'user' } } });
  assert.equal(board.resolveKeyClash(loser).changed, true);
  const after = board.get(cardIdFor(key));
  assert.equal(after.title, 'Renamed');
  const again = board.resolveKeyClash(loser);
  assert.deepEqual([again.winnerId, again.changed, again.orphanedEventId], [cardIdFor(key), false, null]);
  assert.equal(board.get(cardIdFor(key)).updatedAt, after.updatedAt, 'no updatedAt bump, so no push and no calendar pass');
});

test('when both clashing cards have calendar events, the survivor keeps its own and the other is handed back for removal', async () => {
  const board = openBoard(path.join(tempDir(), 'b.db'), { deviceId: A, now: clock });
  const r = '00000000-0000-4000-8000-0000000000aa';
  const l = '00000000-0000-4000-8000-0000000000bb';
  board.applyReplica([planted(r, 'avenue:old'), planted(l, 'avenue:new')]);
  board.setCalendarEvent(r, 'EVT-R');
  board.setCalendarEvent(l, 'EVT-L');
  const rekeyed = planted(r, 'avenue:new', { stamps: { ...planted('x', 'k').stamps, content: { at: '2026-11-01T00:00:01.000Z', by: B, origin: 'source' } } });
  const outcome = board.resolveKeyClash(rekeyed);
  assert.deepEqual([outcome.winnerId, outcome.removedId, outcome.orphanedEventId], [r, l, 'EVT-L']);
  assert.equal(board.get(r).calendarEventId, 'EVT-R');

  // Through the replicator, the orphaned event reaches onApplied for the calendar pass.
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  a.board.applyReplica([planted(r, 'avenue:old'), planted(l, 'avenue:new')]);
  a.board.setCalendarEvent(r, 'EVT-R');
  a.board.setCalendarEvent(l, 'EVT-L');
  remote.files.set(B, { sha: 'b1', text: serializeReplica(buildReplica({ deviceId: B, name: 'Mac', platform: 'x', cards: [rekeyed] })) });
  await a.replicator.start();
  assert.deepEqual(a.orphans, ['EVT-L']);
  assert.ok(a.applied.flat().includes(r));
});

// ---- Review fixes: replicated input is checked and clamped ----

test('a replicated stamp from the future is pulled back to five minutes ahead; bad device ids, keys and times are refused', () => {
  const nowMs = Date.parse('2026-11-10T12:00:00.000Z');
  const board = openBoard(path.join(tempDir(), 'b.db'), { deviceId: A, now: () => new Date(nowMs) });
  board.applyReplica([planted(RANDOM, 'avenue:future', {
    createdAt: 'garbage', updatedAt: 'later',
    stamps: { ...stampsAt('2030-01-01T00:00:00.000Z', B, 'user'), progress: { at: '2026-11-01T00:00:00.000Z', by: 'not-a-device', origin: 'source' } },
  })]);
  const stored = board.get(RANDOM);
  assert.equal(stored.stamps.status.at, '2026-11-10T12:05:00.000Z');
  assert.equal(stored.stamps.progress, undefined, 'a stamp that names no device is dropped');
  assert.equal(stored.createdAt, '2026-11-10T12:00:00.000Z', 'a bad createdAt is dropped and replaced');
  // A local user edit a minute later still beats the clamped stamp.
  board.markDone(RANDOM);
  assert.equal(board.get(RANDOM).status, 'done');
  assert.throws(() => board.applyReplica([planted('k', 'x'.repeat(201))]), /source and key/);
  assert.throws(() => board.applyReplica([planted('k', 42)]), /source and key/);
});

test('clampStamps pulls back only stamps past the limit and leaves malformed ones for the merge to drop', () => {
  const { clampStamps } = require('../src/replica/merge.cjs');
  const limit = Date.parse('2026-11-10T12:05:00.000Z');
  const input = { status: { at: '2030-01-01T00:00:00.000Z', by: A, origin: 'user' }, due: { at: '2026-11-01T00:00:00.000Z', by: A, origin: 'source' }, content: 'junk' };
  const out = clampStamps(input, limit);
  assert.equal(out.status.at, '2026-11-10T12:05:00.000Z');
  assert.equal(out.due, input.due);
  assert.equal(out.content, 'junk');
  assert.equal(input.status.at, '2030-01-01T00:00:00.000Z', 'the input is not changed');
  assert.deepEqual(clampStamps(null, limit), {});
});

// ---- Review fixes: clocks, requests and banners from other computers ----

// A peer's file written straight into the remote, with its own clock and requests.
let shaCounter = 0;
function publish(remote, id, name, { writtenAt, requests = [], banner = null, cards = [] }) {
  const replica = buildReplica({ deviceId: id, name, platform: 'x', now: new Date(writtenAt), cards, requests, banner });
  shaCounter += 1;
  remote.files.set(id, { sha: `p${shaCounter}`, text: serializeReplica(replica) });
}

function fixedClock(start) {
  let ms = Date.parse(start);
  return { now: () => new Date(ms), advance: (delta) => { ms += delta; }, iso: (delta = 0) => new Date(ms + delta).toISOString(), get ms() { return ms; } };
}

test('a peer clock more than five minutes off shows a link warning, measured only from a file that changed while watched', async () => {
  const { buildLinkState } = require('../src/replica/link-control.cjs');
  const { validateSettings } = require('../src/config.cjs');
  const time = fixedClock('2026-11-10T12:00:00.000Z');
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk', { now: time.now });
  publish(remote, B, 'Mac', { writtenAt: time.iso(-3 * 60 * 60 * 1000) });
  await a.replicator.start();
  assert.equal(a.replicator.peers()[0].clockSkewMs, null, 'a file read for the first time may simply be old');
  publish(remote, B, 'Mac', { writtenAt: time.iso(10 * 60 * 1000) });
  await a.replicator.syncNow();
  const settings = validateSettings({ link: { enabled: true, repo: 'Someone/sync-data', name: 'Desk' } });
  const state = buildLinkState({ settings, hasToken: true, peers: a.replicator.peers(), nowMs: time.ms });
  assert.equal(state.peers[0].clockWarning, 'Mac clock is off by 10 min');
  publish(remote, B, 'Mac', { writtenAt: time.iso(60 * 1000) });
  await a.replicator.syncNow();
  assert.equal(buildLinkState({ settings, hasToken: true, peers: a.replicator.peers(), nowMs: time.ms }).peers[0].clockWarning, '');
});

const signIn = (id, site = 'avenue') => ({ id, type: 'sign-in', site, at: '2026-11-10T11:00:00.000Z', target: A });

test('requests count from when this computer first saw them, only from a computer already known', async () => {
  const time = fixedClock('2026-11-10T12:00:00.000Z');
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk', { now: time.now });
  // B's clock runs an hour behind: by its own times every request looks an hour old.
  const behind = () => time.iso(-60 * 60 * 1000);
  publish(remote, B, 'Mac', { writtenAt: behind() });
  await a.replicator.start();
  publish(remote, B, 'Mac', { writtenAt: behind(), requests: [signIn('r1')] });
  await a.replicator.syncNow();
  assert.deepEqual(a.requests.map((r) => r.id), ['r1'], 'a skewed peer is not dropped silently');

  // A computer seen for the first time: its request waits, unhandled, for its next update.
  publish(remote, C, 'Laptop', { writtenAt: time.iso(), requests: [signIn('c1')] });
  await a.replicator.syncNow();
  assert.deepEqual(a.requests.map((r) => r.id), ['r1']);
  assert.ok(a.logs.some((line) => /before this computer knew it/.test(line)));
  publish(remote, C, 'Laptop', { writtenAt: time.iso(1000), requests: [signIn('c1')] });
  await a.replicator.syncNow();
  assert.deepEqual(a.requests.map((r) => r.id), ['r1', 'c1']);

  // A request first seen more than five minutes ago is stale, however its file is rewritten.
  const D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  publish(remote, D, 'Old', { writtenAt: time.iso(), requests: [signIn('d1', 'echo')] });
  await a.replicator.syncNow();
  time.advance(6 * 60 * 1000);
  publish(remote, D, 'Old', { writtenAt: time.iso(), requests: [signIn('d1', 'echo')] });
  await a.replicator.syncNow();
  assert.ok(!a.requests.some((r) => r.id === 'd1'));
});

test('sign-ins for another computer: one per computer per site in five minutes, six an hour in all', async () => {
  const { MAX_PEER_SIGN_INS_PER_HOUR, PEER_SIGN_IN_GAP_MS } = require('../src/replica/replicator.cjs');
  const time = fixedClock('2026-11-10T12:00:00.000Z');
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk', { now: time.now });
  publish(remote, B, 'Mac', { writtenAt: time.iso() });
  await a.replicator.start();
  const send = async (...requests) => { publish(remote, B, 'Mac', { writtenAt: time.iso(), requests }); await a.replicator.syncNow(); };
  await send(signIn('s1'));
  await send(signIn('s1'), signIn('s2'));
  assert.deepEqual(a.requests.map((r) => r.id), ['s1'], 'a second sign-in to the same site too soon is skipped');
  assert.ok(a.logs.some((line) => /too soon/.test(line)));
  await send(signIn('s2'), signIn('e1', 'echo'));
  assert.deepEqual(a.requests.map((r) => r.id), ['s1', 'e1'], 'a skipped request stays handled; another site is fine');
  time.advance(PEER_SIGN_IN_GAP_MS + 1000);
  await send(signIn('s3'));
  assert.deepEqual(a.requests.map((r) => r.id), ['s1', 'e1', 's3']);
  await send(...['x1', 'x2', 'x3', 'x4'].map((id, i) => signIn(id, `site${i}`)));
  assert.equal(a.requests.length, MAX_PEER_SIGN_INS_PER_HOUR, 'the hourly cap holds across sites');
  time.advance(61 * 60 * 1000);
  await send(signIn('later'));
  assert.equal(a.requests.at(-1).id, 'later', 'the cap clears after an hour');
});

test('the hourly cap on sign-ins for other computers survives a restart', async () => {
  const { MAX_PEER_SIGN_INS_PER_HOUR, PEER_SIGN_IN_GAP_MS } = require('../src/replica/replicator.cjs');
  const { handledFile } = require('../src/replica/link-control.cjs');
  const time = fixedClock('2026-11-10T12:00:00.000Z');
  const remote = memoryRemote();
  const file = path.join(tempDir(), 'link-sign-ins.json');
  const signIns = handledFile(file);
  const a = device(remote, A, 'Desk', { now: time.now, signIns });
  publish(remote, B, 'Mac', { writtenAt: time.iso() });
  await a.replicator.start();
  const send = async (target, ...requests) => { publish(remote, B, 'Mac', { writtenAt: time.iso(), requests }); await target.replicator.syncNow(); };
  await send(a, ...Array.from({ length: MAX_PEER_SIGN_INS_PER_HOUR }, (_, i) => signIn(`p${i}`, `site${i}`)));
  assert.equal(a.requests.length, MAX_PEER_SIGN_INS_PER_HOUR);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  await a.replicator.stop();

  // A restart ten minutes later: the cap still holds, and the per-site gap too.
  time.advance(PEER_SIGN_IN_GAP_MS * 2);
  const again = device(remote, A, 'Desk', { now: time.now, signIns });
  await again.replicator.start();
  await send(again, signIn('after-restart', 'site0'), signIn('other', 'fresh'));
  assert.deepEqual(again.requests, [], 'no sign-in runs past the cap after a restart');
  assert.ok(again.logs.some((line) => /too soon/.test(line)));
  await again.replicator.stop();

  // An hour on, they are allowed again; a time ahead of this clock counts as now.
  time.advance(60 * 60 * 1000);
  fs.writeFileSync(file, JSON.stringify([{ key: `${B}|x`, at: time.ms + 10 * 60 * 60 * 1000 }, { key: 1, at: 'bad' }]));
  const third = device(remote, A, 'Desk', { now: time.now, signIns });
  await third.replicator.start();
  await send(third, signIn('hour-later', 'x'), signIn('y1', 'y'));
  assert.deepEqual(third.requests.map((r) => r.id), ['y1'], 'the future entry holds its site for the gap, not for ten hours');
  time.advance(PEER_SIGN_IN_GAP_MS + 1000);
  await send(third, signIn('x-later', 'x'));
  assert.deepEqual(third.requests.map((r) => r.id), ['y1', 'x-later']);
  await third.replicator.stop();
});

test('a peer banner counts from when it was first seen here, not from the peer clock', async () => {
  const { activeBanner, REQUEST_TTL_MS } = require('../src/replica/replicator.cjs');
  const time = fixedClock('2026-11-10T12:00:00.000Z');
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk', { now: time.now });
  publish(remote, B, 'Mac', { writtenAt: time.iso(), banner: { site: 'avenue', mfaNumber: '42', at: time.iso(-2 * 60 * 60 * 1000) } });
  await a.replicator.start();
  assert.equal(activeBanner(a.replicator.peers()[0], time.ms).mfaNumber, '42');
  assert.equal(a.timers.live().at(-1).ms, FAST_POLL_MS);
  time.advance(REQUEST_TTL_MS + 1000);
  assert.equal(activeBanner(a.replicator.peers()[0], time.ms), null);
});

// ---- Review fixes: stop, flush and backoff ----

test('a cycle in flight when stop() is called changes nothing, and stop() waits for it', async () => {
  const remote = memoryRemote();
  const source = device(remote, B, 'Mac');
  ingest(source.board);
  await source.replicator.start();
  await source.replicator.stop();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slow = { ...remote, listDevices: async () => { await gate; return remote.listDevices(); } };
  const a = device(slow, A, 'Desk');
  void a.replicator.start();
  await new Promise((resolve) => setImmediate(resolve));
  let stopped = false;
  const stopping = a.replicator.stop().then(() => { stopped = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopped, false, 'stop waits for the cycle in flight');
  const writes = remote.calls.write;
  release();
  await stopping;
  assert.equal(a.board.list().length, 0, 'no cards applied after stop');
  assert.equal(remote.calls.write, writes, 'nothing written after stop');
  assert.equal(a.applied.length, 0);
  assert.equal(a.timers.live().length, 0);
  assert.equal(a.replicator.status().state, 'off');
});

test('flush pushes a change still on its debounce, and only while the link works', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  await a.replicator.start();
  ingest(a.board);
  a.replicator.notifyChange();
  const writes = remote.calls.write;
  await a.replicator.flush();
  assert.equal(remote.calls.write, writes + 1);
  assert.equal(a.timers.live().filter((h) => h.ms === PUSH_DEBOUNCE_MS).length, 0);
  await a.replicator.stop();
  ingest(a.board, 'k2', 'Two');
  await a.replicator.flush();
  assert.equal(remote.calls.write, writes + 1, 'a stopped link does not push');
});

test('a rate limit waits for its real reset time, up to an hour', async () => {
  const { MAX_RATE_BACKOFF_MS } = require('../src/replica/replicator.cjs');
  const remote = memoryRemote();
  const limit = (ms) => Object.assign(new Error('limit'), { name: 'RemoteRateLimitError', backoffMs: ms });
  const a = device(remote, A, 'Desk');
  remote.hooks.fail = limit(40 * 60 * 1000);
  await a.replicator.start();
  assert.equal(a.timers.live().at(-1).ms, 40 * 60 * 1000);
  const b = device(remote, B, 'Mac');
  remote.hooks.fail = limit(3 * 60 * 60 * 1000);
  await b.replicator.start();
  assert.equal(b.timers.live().at(-1).ms, MAX_RATE_BACKOFF_MS);
});

test('a sign-in request made while the link backs off is pushed straight away', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk', { randomId: () => 'urgent' });
  await a.replicator.start();
  remote.hooks.fail = new RemoteNetworkError('down');
  await a.timers.fire(POLL_MS);
  assert.equal(a.replicator.status().state, 'error');
  remote.hooks.fail = null;
  a.replicator.request('sign-in', 'avenue', B);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(JSON.parse(remote.files.get(A).text).requests.map((r) => r.id), ['urgent']);
  assert.equal(a.replicator.status().state, 'ok');
});

test('a peer with many new cards gives 200 per pull and the rest on later pulls', async () => {
  const remote = memoryRemote();
  const flood = device(remote, A, 'Leaked');
  const total = MAX_NEW_CARDS_PER_PEER_PULL * 2 + 50;
  for (let i = 0; i < total; i += 1) ingest(flood.board, `avenue:f${i}`, `Card ${i}`);
  await flood.replicator.start();
  const b = device(remote, B, 'Mac');
  await b.replicator.start();
  assert.equal(b.board.list().length, MAX_NEW_CARDS_PER_PEER_PULL);
  assert.equal(b.logs.filter((m) => /held back/.test(m)).length, 1);
  await b.replicator.syncNow();
  assert.equal(b.board.list().length, MAX_NEW_CARDS_PER_PEER_PULL * 2);
  await b.replicator.syncNow();
  assert.equal(b.board.list().length, total);
  const callsBefore = remote.calls.read;
  await b.replicator.syncNow();
  assert.equal(remote.calls.read, callsBefore, 'a fully taken file is not read again');
});

test('updates to cards already held are not capped', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk');
  const count = MAX_NEW_CARDS_PER_PEER_PULL + 20;
  const cards = Array.from({ length: count }, (_, i) => ingest(a.board, `avenue:u${i}`, `Card ${i}`));
  await a.replicator.start();
  const b = device(remote, B, 'Mac');
  await b.replicator.start();
  await b.replicator.syncNow();
  assert.equal(b.board.list().length, count);
  for (const card of cards) a.board.markDone(card.id);
  await a.replicator.syncNow();
  await b.replicator.syncNow();
  assert.equal(b.board.list({ status: 'done' }).length, count);
});

test('only 8 changed peer files are read per pull and the rest follow', async () => {
  const remote = memoryRemote();
  const peerCount = MAX_PEER_FILES_PER_PULL + 3;
  for (let i = 0; i < peerCount; i += 1) {
    const id = `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`;
    const peer = device(remote, id, `Peer ${i}`);
    ingest(peer.board, `avenue:p${i}`, `Card ${i}`);
    await peer.replicator.start();
    peer.replicator.stop();
  }
  const me = device(remote, C, 'Me');
  await me.replicator.start();
  assert.equal(me.board.list().length, MAX_PEER_FILES_PER_PULL);
  assert.equal(me.logs.filter((m) => /read 8 this time/.test(m)).length, 1);
  await me.replicator.syncNow();
  assert.equal(me.board.list().length, peerCount);
});
