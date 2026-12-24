'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { openNotices } = require('../src/notices/store.cjs');
const { textHash, firstSentence } = require('../src/notices/text.cjs');
const { openBoard } = require('../src/board/store.cjs');
const { buildReplica, parseReplica, serializeReplica, replicaDigest } = require('../src/replica/replica-file.cjs');
const { createBoardApi } = require('../src/board/api.cjs');
const { explicitDueDate, importAvenueNotices } = require('../src/notices/avenue.cjs');
const { isAvenueUrl } = require('../src/notices/links.cjs');
const { cardIdFor } = require('../src/board/card-id.cjs');

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date('2026-10-28T12:00:00Z');
let clock = T0;
const now = () => clock;
const iso = (days) => new Date(T0.getTime() + days * DAY).toISOString();

test('a user dismiss survives a source update and replicates', () => {
  clock = T0;
  const a = openNotices(':memory:', { now, deviceId: A });
  const b = openNotices(':memory:', { now, deviceId: B });
  const key = 'avenue:1:news-9';
  const { notice } = a.upsertFromSource({ sourceKey: key, course: 'C', title: 'Room change', summary: 'Moved', readFull: false, postedAt: iso(-1), url: 'https://avenue.cllmcmaster.ca/x' });
  assert.equal(notice.id, cardIdFor(key));
  clock = new Date(T0.getTime() + 1000);
  a.dismiss(notice.id);
  clock = new Date(T0.getTime() + 2000);
  assert.equal(a.upsertFromSource({ sourceKey: key, course: 'C', title: 'Room change', summary: 'Moved to BSB 147', readFull: true, postedAt: iso(-1), url: 'https://avenue.cllmcmaster.ca/x' }).change, 'updated');
  assert.equal(a.get(notice.id).status, 'dismissed');
  assert.equal(a.get(notice.id).summary, 'Moved to BSB 147');
  b.applyReplica(a.list());
  assert.equal(b.get(notice.id).status, 'dismissed');
  assert.equal(b.get(notice.id).summary, 'Moved to BSB 147');
  // A later source update on another computer cannot undo it either.
  clock = new Date(T0.getTime() + 9000);
  b.upsertFromSource({ sourceKey: key, course: 'C', title: 'Room change', summary: 'Moved again', readFull: true, postedAt: iso(-1), url: 'https://avenue.cllmcmaster.ca/x' });
  a.applyReplica(b.list());
  assert.equal(a.get(notice.id).status, 'dismissed');
  assert.equal(a.get(notice.id).summary, 'Moved again');
  clock = T0;
});

test('an unchanged upsert writes nothing, so the replica does not change', () => {
  clock = T0;
  const store = openNotices(':memory:', { now, deviceId: A });
  const fields = { sourceKey: 'avenue:1:news-1', course: 'C', title: 'T', summary: 'S', readFull: false, postedAt: iso(-1), url: null };
  store.upsertFromSource(fields);
  const before = replicaDigest(buildReplica({ deviceId: A, now: T0, notices: store.list() }));
  clock = new Date(T0.getTime() + 5000);
  assert.equal(store.upsertFromSource(fields).change, 'unchanged');
  assert.equal(replicaDigest(buildReplica({ deviceId: A, now: clock, notices: store.list() })), before);
  clock = T0;
});

test('list filters by status and mark read is stamped as the user', () => {
  clock = T0;
  const store = openNotices(':memory:', { now, deviceId: A });
  const { notice } = store.upsertFromSource({ sourceKey: 'k', course: '', title: 'T', summary: 'S', postedAt: null });
  assert.equal(store.list({ status: 'unread' }).length, 1);
  store.markRead(notice.id);
  assert.equal(store.list({ status: 'unread' }).length, 0);
  assert.equal(store.get(notice.id).stamps.status.origin, 'user');
  assert.throws(() => store.list({ status: 'bogus' }), /status must be/);
});

test('clear all dismisses read and unread notices with one shared user stamp', () => {
  let time = T0;
  const store = openNotices(':memory:', { now: () => time, deviceId: A });
  const peer = openNotices(':memory:', { deviceId: B });
  const add = (sourceKey) => store.upsertFromSource({ sourceKey, title: 'Fixture notice' }).notice;
  const unread = add('unread');
  const read = store.markRead(add('read').id);
  const dismissed = store.dismiss(add('dismissed').id);
  peer.applyReplica(store.list());
  time = new Date(iso(1));
  assert.equal(store.dismissAll(), 2);
  for (const notice of [unread, read]) {
    const result = store.get(notice.id);
    assert.equal(result.status, 'dismissed');
    assert.equal(result.updatedAt, iso(1));
    assert.deepEqual(result.stamps.status, { at: iso(1), by: A, origin: 'user' });
    assert.deepEqual(result.stamps.content, notice.stamps.content);
    assert.deepEqual(store.markRead(notice.id), result, 'a pending open cannot bring back a cleared notice');
  }
  assert.deepEqual(store.get(dismissed.id), dismissed);
  assert.equal(store.dismissAll(), 0);
  peer.applyReplica(store.changedSince(iso(1)));
  assert.equal(peer.list({ status: 'dismissed' }).length, 3);
  store.close();
  peer.close();
});

test('replica parsing drops malformed notices and hashes', () => {
  const file = buildReplica({ deviceId: A, now: T0 });
  const good = { id: cardIdFor('k'), status: 'unread', course: 'C', title: 'T', summary: 'S', readFull: false, postedAt: null, url: 'https://avenue.cllmcmaster.ca/a', stamps: {} };
  const raw = JSON.stringify({ ...file, notices: [good, { ...good, id: 'nope' }, { ...good, status: 'weird' }, { ...good, url: 'javascript:alert(1)' }], readHashes: [textHash('a'), 'short', 7] });
  const parsed = parseReplica(raw);
  assert.equal(parsed.notices.length, 1);
  assert.deepEqual(parsed.readHashes, [textHash('a')]);
});

test('first sentence is clipped to 160 characters; only Brightspace https links open', () => {
  assert.equal(firstSentence('One. Two.'), 'One.');
  assert.ok(firstSentence('word '.repeat(100)).length <= 160);
  const hosts = ['avenue.cllmcmaster.ca'];
  assert.ok(isAvenueUrl('https://avenue.cllmcmaster.ca/d2l/x', hosts));
  assert.ok(!isAvenueUrl('http://avenue.cllmcmaster.ca/d2l/x', hosts));
  assert.ok(!isAvenueUrl('https://evil.example/', hosts));
  assert.ok(!isAvenueUrl(null, hosts));
});

test('GET /notices lists with a status filter and hides internals', async () => {
  clock = T0;
  const board = openBoard(':memory:', { now });
  const notices = openNotices(':memory:', { now });
  const first = notices.upsertFromSource({ sourceKey: 'a', course: 'C', title: 'One', summary: 'S', postedAt: iso(-1) }).notice;
  notices.upsertFromSource({ sourceKey: 'b', course: 'C', title: 'Two', summary: 'S', postedAt: iso(-2) });
  notices.dismiss(first.id);
  const api = createBoardApi({ board, notices, token: 'secret', port: 0, now });
  const port = await api.listen();
  const get = (path) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path, headers: { authorization: 'Bearer secret' } }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(text) }));
    }).on('error', reject);
  });
  try {
    assert.equal((await get('/notices')).body.notices.length, 2);
    const unread = await get('/notices?status=unread');
    assert.deepEqual(unread.body.notices.map((notice) => notice.title), ['Two']);
    assert.equal('stamps' in unread.body.notices[0], false);
    assert.equal((await get('/notices?status=bogus')).status, 400);
  } finally { await api.close(); }
});

test('two replicators share notices and read hashes through the remote', async () => {
  const { createReplicator } = require('../src/replica/replicator.cjs');
  clock = T0;
  const files = new Map();
  let counter = 0;
  const remote = {
    listDevices: async () => ({ files: [...files].map(([id, f]) => ({ id, sha: f.sha })), unchanged: false }),
    readDevice: async (id) => (files.has(id) ? { text: files.get(id).text, sha: files.get(id).sha } : null),
    writeDevice: async (id, text) => { counter += 1; files.set(id, { text, sha: `s${counter}` }); return { sha: `s${counter}` }; },
  };
  const make = (deviceId) => {
    const parts = { board: openBoard(':memory:', { now, deviceId }), notices: openNotices(':memory:', { now, deviceId }) };
    const replicator = createReplicator({
      board: parts.board, notices: parts.notices, remote, deviceId, getInfo: () => ({ name: deviceId, platform: 'test' }),
      now, setTimer: () => ({}), clearTimer: () => {},
    });
    return { ...parts, replicator };
  };
  const pc = make(A);
  const mac = make(B);
  await pc.replicator.start();
  await mac.replicator.start();
  pc.notices.upsertFromSource({ sourceKey: 'avenue:1:news-1', title: 'Course notice' });
  pc.notices.addHashes([textHash('legacy notice')]);
  await pc.replicator.syncNow();
  await mac.replicator.syncNow();
  assert.equal(mac.notices.list().length, 1);
  assert.deepEqual(mac.notices.readHashes(), pc.notices.readHashes());
  clock = new Date(T0.getTime() + 1000);
  mac.notices.dismiss(mac.notices.list()[0].id);
  await mac.replicator.syncNow();
  await pc.replicator.syncNow();
  assert.equal(pc.notices.list()[0].status, 'dismissed');
  await pc.replicator.stop();
  await mac.replicator.stop();
  clock = T0;
});

test('read hashes keep the newest 5000 when cut, in order', () => {
  const hashes = Array.from({ length: 5100 }, (_, i) => textHash(String(i)));
  const file = buildReplica({ deviceId: A, now: T0, readHashes: hashes });
  assert.equal(file.readHashes.length, 5000);
  assert.deepEqual(file.readHashes, hashes.slice(0, 5000));
  const store = openNotices(':memory:', { now, deviceId: A });
  store.addHashes(hashes.slice(0, 3));
  assert.deepEqual(store.readHashes(), hashes.slice(0, 3), 'order survives a round trip');
});

test('announcement imports keep the source link, preserve notice history, and update the same explicit deadline', () => {
  const notices = openNotices(':memory:', { now });
  const board = openBoard(':memory:', { now });
  const url = 'https://avenue.cllmcmaster.ca/d2l/le/news/1/2/view';
  const source = { noticeKey: 'avenue:1:news-2', title: 'Design report', course: 'ENG 100', url };
  const sync = (html) => importAvenueNotices({ sources: [{ ...source, html }], notices, board, now: T0 });
  const html = '<p>Deadline: November 6, 2026 at 8:30 p.m. EST</p>';
  const first = sync(html);
  assert.equal(first.added, 1);
  assert.equal(first.cards[0].card.dueAt, '2026-11-07T01:30:00.000Z');
  assert.equal(first.cards[0].card.url, url);
  const id = first.cards[0].card.id;
  const noticeId = notices.list()[0].id;
  notices.dismiss(noticeId);
  board.markDone(id);
  assert.deepEqual(sync(html), { added: 0, changed: false, cards: [] });
  const moved = sync('<p>Deadline: 2026-11-09T20:30:00-05:00</p>');
  assert.equal(moved.cards[0].card.id, id);
  assert.equal(moved.cards[0].card.doneBy, 'user');
  assert.equal(notices.get(noticeId).status, 'dismissed');
  board.close();
  notices.close();
});

test('implicit, contradictory, and invalid announcement dates produce no ticket', () => {
  assert.equal(explicitDueDate('Nothing is due this weekend.'), null);
  assert.equal(explicitDueDate('Due: 2026-11-01'), null);
  assert.equal(explicitDueDate('Due: 2026-11-31T23:59:00Z'), null);
  assert.equal(explicitDueDate('Due: 2026-11-01T23:59:00Z. Deadline: 2026-11-02T23:59:00Z'), null);
});

test('refetching a legacy notice at the same revision preserves its content and history', () => {
  const notices = openNotices(':memory:', { now });
  const board = openBoard(':memory:', { now });
  const url = 'https://avenue.cllmcmaster.ca/d2l/le/news/1/3/view';
  const source = { noticeKey: 'avenue:1:news-3', title: 'Room change', course: 'ENG 100', url, postedAt: iso(-2) };
  const { notice } = notices.upsertFromSource({ ...source, sourceKey: source.noticeKey, summaryBy: 'ai', summary: 'See the new room.' });
  notices.dismiss(notice.id);
  const before = notices.get(notice.id);
  importAvenueNotices({ sources: [{ ...source, text: 'Different first line.' }], notices, board, now: T0 });
  assert.deepEqual(notices.get(notice.id), before);
  board.close();
  notices.close();
});
