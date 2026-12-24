'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { openBoard, BoardError } = require('../src/board/store.cjs');
const { cardIdFor } = require('../src/board/card-id.cjs');
const { autoDoneAction, sourceProgress } = require('../src/board/auto-done.cjs');
const { ingestChildsMath, ingestLoncapa, ingestAvenue } = require('../src/board/ingest.cjs');
const { createBoardApi } = require('../src/board/api.cjs');
const { getDeviceId } = require('../src/device-id.cjs');
const { READ_LONCAPA_PAGE } = require('../src/hidden-browser.cjs');

const DEVICE = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-10-28T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days) => new Date(NOW.getTime() + days * DAY).toISOString();
const config = { courses: [], childsMath: { course: 'MATH 1ZC3' }, loncapa: { course: 'PHYSICS 1D03' } };

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'board-v2-'));
function clocked(file, extra = {}) {
  let tick = 0;
  return openBoard(file, { now: () => new Date(NOW.getTime() + tick++ * 1000), deviceId: DEVICE, ...extra });
}

const V1_SCHEMA = `CREATE TABLE cards (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, source_key TEXT NOT NULL UNIQUE, course TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'assignment', due_at TEXT, source_due_at TEXT,
  due_pinned INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'done', 'archived')),
  calendar_event_id TEXT, created_at TEXT NOT NULL, done_at TEXT);`;

function makeV1(file) {
  const db = new DatabaseSync(file);
  db.exec(V1_SCHEMA);
  const insert = db.prepare('INSERT INTO cards (id, source, source_key, course, title, kind, due_at, source_due_at, due_pinned, status, calendar_event_id, created_at, done_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  insert.run('legacy-todo', 'avenue', 'avenue:1:a', 'MATH 1ZC3', 'Assignment 1', 'assignment', at(3), at(2), 1, 'todo', 'event-1', at(-10), null);
  insert.run('legacy-done', 'childsmath', 'cm:b', 'MATH 1ZC3', 'Quiz 1', 'quiz', at(-5), at(-5), 0, 'done', null, at(-20), at(-6));
  insert.run('legacy-arch', 'manual', 'manual:c', '', 'Old thing', 'other', null, null, 0, 'archived', 'event-3', at(-40), null);
  db.close();
}

test('v1 database migrates in place: ids, statuses, dates and calendar links kept, every group stamped', () => {
  const dir = tempDir();
  const file = path.join(dir, 'board.db');
  makeV1(file);
  const board = clocked(file);
  const todo = board.get('legacy-todo');
  assert.deepEqual([todo.status, todo.dueAt, todo.sourceDueAt, todo.duePinned, todo.calendarEventId], ['todo', at(3), at(2), true, 'event-1']);
  assert.equal(board.get('legacy-arch').calendarEventId, 'event-3');
  const done = board.get('legacy-done');
  assert.equal(done.status, 'done');
  assert.equal(done.doneBy, 'user');
  assert.equal(done.updatedAt, at(-6));
  assert.deepEqual(done.stamps.status, { at: at(-6), by: DEVICE, origin: 'user' });
  assert.equal(done.stamps.due.origin, 'system');
  assert.deepEqual(Object.keys(todo.stamps).sort(), ['content', 'due', 'progress', 'status']);
  assert.equal(todo.stamps.status.origin, 'system');
  assert.equal(todo.stamps.status.at, at(-10));
  assert.equal(board.get('legacy-arch').stamps.status.origin, 'user');
  board.close();
  const check = new DatabaseSync(file);
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, 2);
  check.close();
});

test('a database with the v2 columns already present but user_version 0 still migrates', () => {
  const dir = tempDir();
  const file = path.join(dir, 'board.db');
  makeV1(file);
  const db = new DatabaseSync(file);
  db.exec('ALTER TABLE cards ADD COLUMN done_by TEXT; ALTER TABLE cards ADD COLUMN url TEXT');
  db.close();
  const board = clocked(file);
  assert.equal(board.get('legacy-done').stamps.status.origin, 'user');
  board.close();
  const check = new DatabaseSync(file);
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, 2);
  check.close();
});

test('openBoard closes the handle and rethrows when migration fails', () => {
  const dir = tempDir();
  const file = path.join(dir, 'board.db');
  makeV1(file);
  fs.mkdirSync(`${file}.pre-v2.tmp`);
  assert.throws(() => clocked(file));
  fs.rmSync(`${file}.pre-v2.tmp`, { recursive: true });
  const board = clocked(file);
  assert.equal(board.get('legacy-todo').title, 'Assignment 1');
  board.close();
});

test('the pre-v2 backup is made once and holds the v1 data', () => {
  const dir = tempDir();
  const file = path.join(dir, 'board.db');
  makeV1(file);
  clocked(file).close();
  const backup = `${file}.pre-v2`;
  assert.ok(fs.existsSync(backup));
  const copy = new DatabaseSync(backup);
  assert.equal(copy.prepare('PRAGMA user_version').get().user_version, 0);
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM cards').get().n, 3);
  assert.throws(() => copy.prepare('SELECT updated_at FROM cards').all());
  copy.close();
  fs.writeFileSync(backup, 'sentinel');
  clocked(file).close();
  assert.equal(fs.readFileSync(backup, 'utf8'), 'sentinel', 'a second open does not replace it');
});

test('a fresh database is v2 without a backup, and migration runs once', () => {
  const dir = tempDir();
  const file = path.join(dir, 'board.db');
  const board = clocked(file);
  board.create({ title: 'New' });
  board.close();
  assert.equal(fs.existsSync(`${file}.pre-v2`), false);
  clocked(file).close();
  assert.equal(fs.existsSync(`${file}.pre-v2`), false);
});

test('new source cards get the same id on every computer; existing ids are kept', () => {
  const one = clocked(':memory:');
  const two = clocked(':memory:', { deviceId: '22222222-2222-4222-8222-222222222222' });
  const item = { source: 'avenue', sourceKey: 'avenue:7:9', course: 'X', title: 'Essay', kind: 'assignment', dueAt: at(2) };
  const a = one.upsertFromSource(item).card;
  const b = two.upsertFromSource(item).card;
  assert.equal(a.id, b.id);
  assert.equal(a.id, cardIdFor('avenue:7:9'));
  assert.match(a.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.notEqual(cardIdFor('avenue:7:10'), a.id);
});

test('writes stamp the groups they change with the right origin and bump updatedAt', () => {
  const b = clocked(':memory:');
  const { card } = b.upsertFromSource({ source: 'avenue', sourceKey: 'k', course: 'X', title: 'Essay', kind: 'assignment', dueAt: at(2) });
  assert.ok(Object.values(card.stamps).every((stamp) => stamp.origin === 'source' && stamp.by === DEVICE));
  const done = b.markDone(card.id);
  assert.equal(done.stamps.status.origin, 'user');
  assert.equal(done.doneBy, 'user');
  assert.equal(done.stamps.due.origin, 'source');
  assert.ok(done.updatedAt > card.updatedAt);
  const edited = b.patch(card.id, { dueAt: at(9) });
  assert.equal(edited.stamps.due.origin, 'user');
  assert.equal(edited.duePinned, true);
  assert.equal(edited.stamps.content.origin, 'source');
  const absorbedInto = b.create({ title: 'Other' });
  const dup = b.create({ title: 'Dup' });
  b.absorb(absorbedInto.id, dup.id);
  assert.deepEqual([b.get(dup.id).status, b.get(dup.id).stamps.status.origin], ['archived', 'system']);
  const before = b.get(card.id).updatedAt;
  b.setCalendarEvent(card.id, 'e1');
  assert.equal(b.get(card.id).updatedAt, before, 'the calendar link is local and not a change');
});

test('changedSince returns cards written after the time, and rejects bad input', () => {
  const b = clocked(':memory:');
  const first = b.create({ title: 'First' });
  const second = b.create({ title: 'Second' });
  assert.deepEqual(b.changedSince(first.updatedAt).map((card) => card.id), [first.id, second.id], 'inclusive: a same-millisecond write is never missed');
  assert.deepEqual(b.changedSince(second.updatedAt).map((card) => card.id), [second.id]);
  assert.deepEqual(b.changedSince(new Date(Date.parse(second.updatedAt) + 1).toISOString()), []);
  assert.equal(b.changedSince('2000-01-01T00:00:00Z').length, 2);
  assert.throws(() => b.changedSince('yesterday'), BoardError);
});

test('applyReplica merges by field group, keeps the local calendar link and skips key clashes', () => {
  const b = clocked(':memory:');
  const { card } = b.upsertFromSource({ source: 'avenue', sourceKey: 'k', course: 'X', title: 'Essay', kind: 'assignment', dueAt: at(2) });
  b.setCalendarEvent(card.id, 'mine');
  const remote = { ...card, calendarEventId: 'theirs', status: 'done', doneBy: 'user', doneAt: at(1),
    stamps: { ...card.stamps, status: { at: at(1), by: '99999999-9999-4999-8999-999999999999', origin: 'user' } } };
  const clash = { ...remote, id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' };
  const result = b.applyReplica([remote, clash]);
  assert.deepEqual(result, { changedIds: [card.id], skippedIds: [clash.id] });
  const merged = b.get(card.id);
  assert.deepEqual([merged.status, merged.calendarEventId], ['done', 'mine']);
  assert.throws(() => b.applyReplica([{ ...remote, status: 'bogus' }]), BoardError);
  const fresh = b.applyReplica([{ ...remote, id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', sourceKey: 'other' }]);
  assert.equal(fresh.changedIds.length, 1);
});

const progressCard = (overrides = {}) => ({ source: 'childsmath', status: 'todo', doneBy: null, progressDone: 9, progressTotal: 9, submittedAt: null, reopenMark: null, ...overrides });

test('auto-done: pure rules', () => {
  assert.equal(autoDoneAction(progressCard()), 'done');
  assert.equal(autoDoneAction(progressCard({ source: 'loncapa', progressDone: 8 })), null);
  assert.equal(autoDoneAction(progressCard({ progressTotal: 0, progressDone: 0 })), null);
  assert.equal(autoDoneAction(progressCard({ source: 'avenue', progressDone: null, progressTotal: null, submittedAt: at(-1) })), 'done');
  assert.equal(autoDoneAction(progressCard({ source: 'avenue', progressDone: null, progressTotal: null })), null);
  for (const source of ['manual', 'ai']) assert.equal(autoDoneAction(progressCard({ source })), null);
  assert.equal(autoDoneAction(progressCard({ status: 'done', doneBy: 'user', progressDone: 1 })), null, 'a user finish is never undone');
  assert.equal(autoDoneAction(progressCard({ status: 'done', doneBy: 'auto', progressDone: 8 })), 'todo');
  assert.equal(autoDoneAction(progressCard({ status: 'archived' })), null);
});

const cm = (done, total = 9) => [{ page: 'Math', title: 'Assignment 5', kind: 'assignment', dueAt: at(3), progressDone: done, progressTotal: total, url: 'https://cm.example/a5' }];

test('progress reaches the card through ingest and finishes it automatically', () => {
  const b = clocked(':memory:');
  ingestChildsMath(b, cm(6), config, NOW);
  const [card] = b.list();
  assert.deepEqual([card.progressDone, card.progressTotal, card.url, card.stamps.progress.origin], [6, 9, 'https://cm.example/a5', 'source']);
  assert.equal(card.status, 'todo');
  const changes = ingestChildsMath(b, cm(9), config, NOW);
  assert.deepEqual(changes.filter(({ automatic }) => automatic).map(({ change }) => change), ['finished']);
  const done = b.get(card.id);
  assert.deepEqual([done.status, done.doneBy, done.stamps.status.origin], ['done', 'auto', 'source']);
  const [reopen] = ingestChildsMath(b, cm(9, 10), config, NOW).filter(({ automatic }) => automatic);
  assert.equal(reopen.change, 'reopened');
  const reopened = b.get(card.id);
  assert.deepEqual([reopened.status, reopened.doneBy, reopened.doneAt, reopened.stamps.status.origin], ['todo', null, null, 'system']);
});

test('a card the user reopened stays open until the source progress changes', () => {
  const b = clocked(':memory:');
  ingestChildsMath(b, cm(9), config, NOW);
  const { id } = b.list()[0];
  b.reopen(id);
  assert.deepEqual(ingestChildsMath(b, cm(9), config, NOW), []);
  assert.equal(b.get(id).status, 'todo');
  ingestChildsMath(b, cm(8), config, NOW);
  assert.equal(b.get(id).reopenMark, null);
  ingestChildsMath(b, cm(9), config, NOW);
  assert.equal(b.get(id).status, 'done');
});

test('an Brightspace submission finishes the card; a new submission after a reopen finishes it again', () => {
  const b = clocked(':memory:');
  const deadline = (submittedAt) => [{ id: 'dropbox-1', orgUnitId: 5, course: 'X', title: 'Essay', dueAt: at(3), submittedAt }];
  ingestAvenue(b, deadline(undefined), NOW);
  assert.equal(b.list()[0].status, 'todo');
  ingestAvenue(b, deadline(at(-1)), NOW);
  const { id } = b.list()[0];
  assert.equal(b.get(id).status, 'done');
  b.reopen(id);
  assert.deepEqual(ingestAvenue(b, deadline(at(-1)), NOW), []);
  ingestAvenue(b, deadline(at(0)), NOW);
  assert.equal(b.get(id).status, 'done');
});

test('an undated Brightspace submission finishes once, never churns, and keeps a reopen held', () => {
  const b = clocked(':memory:');
  const undated = [{ id: 'dropbox-1', orgUnitId: 5, course: 'X', title: 'Essay', dueAt: at(3), submittedAt: '1970-01-01T00:00:00.000Z' }];
  assert.equal(ingestAvenue(b, undated, NOW).filter(({ automatic }) => automatic).length, 1);
  const { id } = b.list()[0];
  const stamp = b.get(id).updatedAt;
  assert.deepEqual(ingestAvenue(b, undated, NOW), []);
  assert.equal(b.get(id).updatedAt, stamp);
  b.reopen(id);
  assert.deepEqual(ingestAvenue(b, undated, NOW), []);
  assert.equal(b.get(id).status, 'todo');
  assert.ok(b.get(id).reopenMark);
});

test('an undated submission never replaces a real submission date', () => {
  const b = clocked(':memory:');
  const dated = '2026-11-10T15:00:00.000Z';
  ingestAvenue(b, [{ id: 'dropbox-2', orgUnitId: 5, course: 'X', title: 'Lab', dueAt: at(3), submittedAt: dated }], NOW);
  ingestAvenue(b, [{ id: 'dropbox-2', orgUnitId: 5, course: 'X', title: 'Lab', dueAt: at(3), submittedAt: '1970-01-01T00:00:00.000Z' }], NOW);
  assert.equal(b.list()[0].submittedAt, dated);
});

test('LON-CAPA progress and manual cards', () => {
  const b = clocked(':memory:');
  ingestLoncapa(b, [{ page: 'P', title: 'Assignment 1', kind: 'assignment', dueAt: at(2), progressDone: 4, progressTotal: 4 }], config, NOW);
  const manual = b.create({ title: 'Mine', dueAt: at(2) });
  assert.equal(b.list().find((card) => card.source === 'loncapa').status, 'done');
  assert.equal(b.get(manual.id).status, 'todo');
});

async function withApi(board, run) {
  const api = createBoardApi({ board, token: 'secret', port: 0, now: () => NOW });
  const port = await api.listen();
  const get = (url) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: url, headers: { authorization: 'Bearer secret' } }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(text) }));
    }).on('error', reject);
  });
  try { await run(get); } finally { await api.close(); }
}

test('API: cards carry progress, submittedAt, doneBy, url and updatedAt; since filters and validates', async () => {
  const b = clocked(':memory:');
  ingestChildsMath(b, cm(9), config, NOW);
  const old = b.create({ title: 'Old' });
  await withApi(b, async (get) => {
    const all = await get('/cards');
    const auto = all.body.cards.find((card) => card.source === 'childsmath');
    assert.deepEqual(auto.progress, { done: 9, total: 9 });
    assert.deepEqual([auto.doneBy, auto.url, auto.submittedAt], ['auto', 'https://cm.example/a5', null]);
    assert.ok(auto.updatedAt);
    assert.equal(auto.stamps, undefined);
    assert.equal(all.body.cards.find((card) => card.id === old.id).progress, null);
    const since = await get(`/cards?since=${encodeURIComponent(auto.updatedAt)}`);
    assert.deepEqual(since.body.cards.map((card) => card.id), [auto.id, old.id]);
    assert.equal((await get('/cards?since=banana')).status, 400);
    assert.equal((await get('/cards?since=')).status, 400);
  });
});

test('device id is a stable UUID in the data folder', () => {
  const dir = tempDir();
  const id = getDeviceId(dir);
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(getDeviceId(dir), id);
  fs.writeFileSync(path.join(dir, 'device-id'), 'junk');
  assert.notEqual(getDeviceId(dir), 'junk');
});

test('the LON-CAPA page reader collects the icon basenames of each row', () => {
  const image = (src) => ({ getAttribute: () => src });
  const row = { children: [{ innerText: 'Problem 1' }], querySelector: () => ({ innerText: 'Problem 1' }), querySelectorAll: () => [image('/adm/lonIcons/navmap.correct.gif?x=1')] };
  const document = {
    title: 'Contents', documentElement: { outerHTML: '<html></html>' },
    querySelector: () => null,
    querySelectorAll: (selector) => (selector === 'tr' ? [row] : []),
  };
  const page = new Function('document', 'location', `return ${READ_LONCAPA_PAGE}`)(document, { href: 'https://x/' });
  assert.deepEqual(page.rows[0].icons, ['navmap.correct.gif']);
});


test('only fresh, complete source observations can change the checkmark', () => {
  const b = clocked(':memory:');
  const [first] = ingestChildsMath(b, cm(6), config, NOW);
  const [fresh] = ingestChildsMath(b, cm(9), config, NOW).filter(({ automatic }) => automatic);
  assert.equal(fresh.card.id, first.card.id);
  assert.equal(sourceProgress(fresh.card), 'Complete on Child’s Math');
  assert.equal(fresh.card.status, 'done');

  assert.deepEqual(ingestChildsMath(b, cm(null), config, NOW), []);
  assert.equal(b.get(first.card.id).status, 'done');
  b.reopen(first.card.id);
  b.markDone(first.card.id);
  ingestChildsMath(b, cm(8), config, NOW);
  assert.equal(b.get(first.card.id).doneBy, 'user');
});

test('a partial LON-CAPA reading leaves the last confirmed progress and status intact', () => {
  const b = clocked(':memory:');
  const item = { page: 'P', title: 'Assignment 1', kind: 'assignment', dueAt: at(2), progressDone: 4, progressTotal: 4 };
  const [created] = ingestLoncapa(b, [item], config, NOW);
  assert.deepEqual(ingestLoncapa(b, [{ ...item, progressDone: 0, progressConfirmed: false }], config, NOW), []);
  const card = b.get(created.card.id);
  assert.deepEqual([card.status, card.progressDone, card.progressTotal], ['done', 4, 4]);

  const changes = ingestLoncapa(b, [{ ...item, progressTotal: 5 }], config, NOW);
  assert.deepEqual(changes.filter(({ automatic }) => automatic).map(({ change }) => change), ['reopened']);
  assert.equal(b.get(card.id).status, 'todo');
});

test('only a current reading checks off an existing open ticket with previously stored completion', () => {
  const b = clocked(':memory:');
  const { card } = b.upsertFromSource({ source: 'childsmath', sourceKey: 'childsmath:math|assignment 5',
    title: 'Assignment 5', kind: 'assignment', dueAt: at(3), progressDone: 9, progressTotal: 9 });
  assert.deepEqual(ingestChildsMath(b, [], config, NOW), []);
  ingestChildsMath(b, cm(undefined), config, NOW);
  assert.equal(b.get(card.id).status, 'todo');
  const changes = ingestChildsMath(b, cm(9), config, NOW).filter(({ automatic }) => automatic);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].card.id, card.id);
  assert.equal(changes[0].card.status, 'done');
});

test('subtasks stay on one ticket through edits, completion, reopen and replication', (t) => {
  const board = clocked(':memory:');
  const peer = clocked(':memory:', { deviceId: '22222222-2222-4222-8222-222222222222' });
  t.after(() => { board.close(); peer.close(); });
  const card = board.create({ title: 'Essay', subtasks: [{ title: '  Outline  ' }, { title: 'Write' }] });
  assert.deepEqual(card.subtasks, [{ title: 'Outline', done: false }, { title: 'Write', done: false }]);
  peer.applyReplica([card]);
  const subtasks = [{ title: 'Outline', done: true }, { title: 'Write draft', done: false }];
  const edited = board.patch(card.id, { subtasks });
  assert.equal(edited.status, 'todo');
  assert.deepEqual(edited.stamps.content, card.stamps.content);
  board.markDone(card.id);
  assert.deepEqual(board.reopen(card.id).subtasks, subtasks);
  peer.applyReplica(board.list());
  assert.deepEqual(peer.list().map((item) => item.subtasks), [subtasks]);
  peer.applyReplica([board.patch(card.id, { subtasks: [] })]);
  assert.deepEqual(peer.get(card.id).subtasks, []);
});

test('invalid subtasks reject the whole edit', (t) => {
  const board = clocked(':memory:');
  t.after(() => board.close());
  const card = board.create({ title: 'Essay' });
  for (const subtasks of ['write', [{ title: ' ' }], [{ title: 'x'.repeat(201) }], [{ title: 'Draft', done: 'false' }], Array(51).fill({ title: 'Read' })]) {
    assert.throws(() => board.patch(card.id, { title: 'Changed', subtasks }), BoardError);
  }
  assert.deepEqual(board.get(card.id), card);
});

test('site refresh keeps edited fields and subtasks while untouched fields still follow the site', (t) => {
  const board = clocked(':memory:');
  t.after(() => board.close());
  const source = { source: 'avenue', sourceKey: 'avenue:7:9', course: 'X', title: 'Work', kind: 'assignment', dueAt: at(2) };
  const { id } = board.upsertFromSource(source).card;
  const subtasks = [{ title: 'Prepare', done: true }];
  board.patch(id, { title: 'My lab', subtasks });
  const refreshed = board.upsertFromSource({ ...source, course: 'Y', kind: 'lab', dueAt: at(3) }).card;
  assert.deepEqual([refreshed.title, refreshed.course, refreshed.kind, refreshed.dueAt], ['My lab', 'Y', 'lab', at(3)]);
  board.patch(id, { course: 'Z', kind: 'quiz' });
  const next = board.upsertFromSource({ ...source, progressDone: 2, progressTotal: 4 }).card;
  assert.deepEqual([next.title, next.course, next.kind, next.progressDone, next.subtasks], ['My lab', 'Z', 'quiz', 2, subtasks]);
});

test('existing v2 boards gain empty checklists without changing their history', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'board.db');
  const initial = clocked(file);
  const card = initial.create({ title: 'Report' });
  initial.close();
  const db = new DatabaseSync(file);
  db.exec('ALTER TABLE cards DROP COLUMN subtasks; ALTER TABLE cards DROP COLUMN edits');
  db.close();
  const upgraded = clocked(file);
  assert.deepEqual(upgraded.get(card.id), card);
  const edited = upgraded.patch(card.id, { title: 'Final report', subtasks: [{ title: 'Proofread' }] });
  upgraded.close();
  const reopened = clocked(file);
  assert.deepEqual(reopened.get(card.id), edited);
  reopened.close();
});
