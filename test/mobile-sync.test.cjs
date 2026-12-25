'use strict';

// The iPhone's sync, end to end: the committed bundle (ios/OnTheSamePage/core.js) in a context with no Node or web
// globals, as in JavaScriptCore, beside two real desktop boards, all talking to one fake GitHub.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { openBoard } = require('../src/board/store.cjs');
const { openNotices } = require('../src/notices/store.cjs');
const { createReplicator } = require('../src/replica/replicator.cjs');
const { createGithubRemote } = require('../src/replica/remote-github.cjs');
const { buildMobile } = require('../scripts/build-core.cjs');
const { createFakeGithub } = require('./support/fake-github.cjs');

const BUNDLE = path.join(__dirname, '..', 'ios', 'OnTheSamePage', 'core.js');
const script = new vm.Script(fs.readFileSync(BUNDLE, 'utf8'), { filename: 'core.js' });
const later = () => new Promise((resolve) => { setTimeout(resolve, 5); });

// `disk` and `keychain` outlive the app, so a second phone() with the same ones is a relaunch.
function phone(github, { disk = {}, keychain = { id: crypto.randomUUID() } } = {}) {
  const logs = [];
  const native = {
    deviceId: () => keychain.id, load: () => disk.text ?? null, save: (text) => { disk.text = text; },
    token: () => keychain.token ?? null, saveToken: (token) => { keychain.token = token; },
    randomId: () => crypto.randomUUID(), sha256: (text) => crypto.createHash('sha256').update(text).digest('hex'),
    toBase64: (text) => Buffer.from(text).toString('base64'), fromBase64: (text) => Buffer.from(text, 'base64').toString(),
    byteLength: (text) => Buffer.byteLength(text), log: (text) => logs.push(text), changed: () => {},
    setTimer: () => 1, clearTimer: () => {},
    fetch(url, method, headers, body, done) {
      github.fetch(url, { method, headers: JSON.parse(headers), body: body ?? undefined })
        .then(async (response) => done(null, response.status, JSON.stringify(Object.fromEntries(response.headers)), await response.text()),
          (error) => done(error.message));
    },
  };
  const context = vm.createContext({ native });
  script.runInContext(context);
  const open = (json) => { const { value, error } = JSON.parse(json); if (error) throw new Error(error); return value; };
  const call = (name, ...args) => open(context.core.call(name, JSON.stringify(args)));
  const run = (name, ...args) => new Promise((resolve) => { context.core.run(name, JSON.stringify(args), resolve); }).then(open);
  const card = (title) => call('view').cards.find((entry) => entry.title === title);
  return { call, run, card, disk, keychain, logs, sync: () => run('syncNow'), connect: () => run('connect', { repo: github.repo, token: github.token, name: 'My iPhone' }) };
}

function computer(t, github, name, platform) {
  const deviceId = crypto.randomUUID();
  const board = openBoard(':memory:', { deviceId });
  const notices = openNotices(':memory:', { deviceId });
  const [owner, repo] = github.repo.split('/');
  const replicator = createReplicator({
    board, notices, deviceId, getInfo: () => ({ name, platform }), setTimer: () => 1, clearTimer: () => {},
    remote: createGithubRemote({ fetch: github.fetch, getToken: async () => github.token, owner, repo }),
  });
  t.after(async () => { await replicator.stop(); board.close(); notices.close(); });
  return { board, notices, replicator, deviceId, sync: () => replicator.syncNow(), card: (title) => board.list().find((entry) => entry.title === title) };
}

async function threeDevices(t) {
  const github = createFakeGithub();
  const mac = computer(t, github, 'MacBook', 'darwin');
  const pc = computer(t, github, 'Desk', 'win32');
  const iphone = phone(github);
  await mac.replicator.start();
  await pc.replicator.start();
  await iphone.connect();
  await iphone.sync();
  // Twice round: the first pass sends every change, the second collects what later devices sent.
  const settle = async () => { for (let pass = 0; pass < 2; pass += 1) for (const device of [mac, pc, iphone]) await device.sync(); };
  return { github, mac, pc, iphone, settle };
}

const fields = ({ id, title, course, kind, dueAt, status, subtasks }) => ({ id, title, course, kind, dueAt, status, subtasks });
function assertSame({ mac, pc, iphone }) {
  const onPhone = iphone.call('view').cards.map(fields).sort((a, b) => a.id.localeCompare(b.id));
  for (const { board } of [mac, pc]) assert.deepEqual(board.list().map(fields).sort((a, b) => a.id.localeCompare(b.id)), onPhone);
}

test('the committed iPhone bundle is built from the current source', () => {
  const [{ text }] = buildMobile({ write: false }).outputFiles;
  assert.equal(fs.readFileSync(BUNDLE, 'utf8'), text, 'Run npm run build:core and commit ios/OnTheSamePage/core.js.');
});

test('a ticket made on any device reaches the other two', async (t) => {
  const all = await threeDevices(t);
  all.mac.board.create({ title: 'From the Mac', course: 'MATH 1ZA3', dueAt: '2027-01-10T17:00:00.000Z' });
  all.pc.board.create({ title: 'From Windows', kind: 'lab', subtasks: [{ title: 'Read' }] });
  all.iphone.call('create', { title: 'From the iPhone · café 📚', course: 'ENG 1A03', kind: 'quiz', dueAt: '2027-01-12T04:59:00.000Z', subtasks: [{ title: 'Draft' }] });
  await all.settle();
  assert.equal(all.iphone.call('view').cards.length, 3);
  assert.equal(all.mac.card('From the iPhone · café 📚').kind, 'quiz');
  assertSame(all);
});

test('check-offs, reopens, edits and subtasks sync both ways', async (t) => {
  const all = await threeDevices(t);
  const { mac, pc, iphone, settle } = all;
  const essay = mac.board.create({ title: 'Essay', course: 'ENG 1A03', subtasks: [{ title: 'Outline' }, { title: 'Draft' }] });
  await settle();
  iphone.call('toggleSubtask', essay.id, 1, 'Draft');
  iphone.call('done', essay.id);
  await settle();
  assert.equal(pc.board.get(essay.id).status, 'done');
  assert.deepEqual(pc.board.get(essay.id).subtasks.map((task) => task.done), [false, true]);
  await later();
  pc.board.reopen(essay.id);
  pc.board.patch(essay.id, { title: 'Essay two', dueAt: '2027-02-01T12:00:00.000Z' });
  await settle();
  assert.equal(iphone.card('Essay two').status, 'todo');
  await later();
  iphone.call('edit', essay.id, { kind: 'exam' }, { kind: essay.kind });
  await settle();
  assert.equal(mac.board.get(essay.id).kind, 'exam');
  assertSame(all);
});

test('offline edits on every device all survive, and the latest edit to one field wins everywhere', async (t) => {
  const all = await threeDevices(t);
  const { github, mac, pc, iphone, settle } = all;
  const lab = mac.board.create({ title: 'Lab 3', course: 'CHEM 1A03', dueAt: '2027-01-10T17:00:00.000Z' });
  await settle();
  github.state.offline = true;
  iphone.call('done', lab.id);
  iphone.call('create', { title: 'Made on the bus' });
  await later();
  mac.board.patch(lab.id, { dueAt: '2027-01-11T17:00:00.000Z' });
  pc.board.patch(lab.id, { title: 'Lab 3 report' });
  await later();
  iphone.call('edit', lab.id, { title: 'Lab 3 write-up' }, { title: lab.title });
  await iphone.sync();
  assert.equal(iphone.call('view').sync.state, 'error');
  github.state.offline = false;
  await settle();
  const merged = pc.board.get(lab.id);
  assert.deepEqual([merged.title, merged.dueAt, merged.status], ['Lab 3 write-up', '2027-01-11T17:00:00.000Z', 'done']);
  assert.ok(mac.card('Made on the bus'));
  assert.equal(iphone.call('view').sync.state, 'ok');
  assertSame(all);
});

test('changes made offline outlive the app being closed, and a reinstalled phone gets everything back', async (t) => {
  const { github, mac, iphone } = await threeDevices(t);
  mac.board.create({ title: 'Older' });
  await mac.sync();
  await iphone.sync();
  github.state.offline = true;
  iphone.call('create', { title: 'Unsent' });
  await iphone.sync();
  github.state.offline = false;
  const relaunched = phone(github, iphone);
  assert.ok(relaunched.card('Unsent'), 'kept on the phone');
  relaunched.call('start');
  await relaunched.sync();
  await mac.sync();
  assert.ok(mac.card('Unsent'));
  // A reinstall empties the disk; the Keychain, and so the device id and the token, stays.
  const reinstalled = phone(github, { keychain: iphone.keychain });
  assert.equal(reinstalled.call('view').cards.length, 0);
  await reinstalled.connect();
  await reinstalled.sync();
  assert.deepEqual(reinstalled.call('view').cards.map((card) => card.title).sort(), ['Older', 'Unsent']);
  assert.equal([...github.files.keys()].filter((name) => name.startsWith('devices/')).length, 3);
});

test('a course-site refresh never undoes a check-off or a new title from the phone', async (t) => {
  const { mac, pc, iphone, settle } = await threeDevices(t);
  const item = { source: 'avenue', sourceKey: 'avenue:a1', course: 'ENG 1A03', title: 'Reflection', kind: 'assignment', dueAt: '2027-01-20T04:59:00.000Z', url: 'https://avenue.cllmcmaster.ca/d2l/x' };
  const { card } = mac.board.upsertFromSource(item);
  await settle();
  iphone.call('edit', card.id, { title: 'Reflection 1' }, { title: card.title });
  iphone.call('done', card.id);
  await settle();
  await later();
  mac.board.upsertFromSource(item);
  pc.board.upsertFromSource(item);
  await settle();
  for (const { board } of [mac, pc]) assert.deepEqual([board.get(card.id).title, board.get(card.id).status], ['Reflection 1', 'done']);
  assert.equal(iphone.call('view').cards.length, 1);
});

test('two cards for one deadline settle on the same survivor on the phone as on the computers', async (t) => {
  const { mac, pc, iphone, settle } = await threeDevices(t);
  // The PC knows the item under a random id, the Mac under the id derived from its key.
  const item = { source: 'loncapa', sourceKey: 'loncapa:hw1', course: 'PHYSICS 1D03', title: 'Homework 1', dueAt: '2027-01-15T04:59:00.000Z' };
  const typed = pc.board.create({ title: 'Homework 1', course: 'PHYSICS 1D03', dueAt: item.dueAt });
  pc.board.rekey(typed.id, { source: item.source, sourceKey: item.sourceKey });
  const { card } = mac.board.upsertFromSource(item);
  await pc.replicator.syncNow();
  await iphone.sync();
  assert.equal(iphone.card('Homework 1').id, typed.id);
  await settle();
  await settle();
  assert.deepEqual([mac, pc].map(({ board }) => board.list().map(({ id }) => id)), [[card.id], [card.id]]);
  assert.deepEqual(iphone.call('view').cards.map(({ id }) => id), [card.id]);
});

test('notices arrive on the phone, and reading or dismissing one there reaches the computers', async (t) => {
  const { mac, pc, iphone, settle } = await threeDevices(t);
  for (const n of [1, 2, 3]) mac.notices.upsertFromSource({ sourceKey: `avenue:n${n}`, course: 'ENG 1A03', title: `Notice ${n}`, summary: 'Room moved.', postedAt: `2026-12-0${n}T12:00:00.000Z`, url: 'https://avenue.cllmcmaster.ca/d2l/n' });
  await settle();
  const [third, second] = iphone.call('view').notices;
  assert.deepEqual([third.title, third.status, third.url], ['Notice 3', 'unread', 'https://avenue.cllmcmaster.ca/d2l/n']);
  iphone.call('readNotice', third.id);
  iphone.call('dismissNotice', second.id);
  await settle();
  assert.deepEqual(pc.notices.list().map((notice) => notice.status), ['read', 'dismissed', 'unread']);
  iphone.call('dismissAllNotices');
  await settle();
  assert.equal(mac.notices.list({ status: 'dismissed' }).length, 3);
});

test('connecting refuses a public repo, a bad token and a wrong name, and saves nothing', async () => {
  const github = createFakeGithub({ isPrivate: false });
  const iphone = phone(github);
  await assert.rejects(iphone.connect(), /This repo is public/);
  await assert.rejects(iphone.run('connect', { repo: github.repo, token: 'github_pat_wrong' }), /did not accept the token/);
  await assert.rejects(iphone.run('connect', { repo: 'student/other', token: github.token }), /cannot reach this repo/);
  await assert.rejects(iphone.run('connect', { repo: 'just-a-name', token: github.token }), /owner\/name/);
  await assert.rejects(iphone.run('connect', { repo: github.repo, token: 'hunter2' }), /not a GitHub token/);
  assert.equal(iphone.keychain.token, undefined);
  assert.equal(iphone.call('view').linked, false);
  assert.equal(github.files.size, 0);
});

test('a repo made public later gets no tickets from any device', async (t) => {
  const github = createFakeGithub({ isPrivate: false });
  const mac = computer(t, github, 'MacBook', 'darwin');
  mac.board.create({ title: 'Private' });
  await mac.replicator.start();
  assert.equal(github.files.size, 0);
  assert.match(mac.replicator.status().lastError, /public/);
});

test('disconnecting forgets the token and keeps the tickets', async (t) => {
  const { iphone } = await threeDevices(t);
  iphone.call('create', { title: 'Keep me' });
  await iphone.run('disconnect');
  assert.equal(iphone.keychain.token, null);
  assert.equal(iphone.call('view').linked, false);
  assert.ok(iphone.card('Keep me'));
  assert.ok(!iphone.disk.text.includes('github_pat'), 'the token is never in the saved file');
});

test('bad input is refused with a plain message and changes nothing', async (t) => {
  const { iphone } = await threeDevices(t);
  assert.throws(() => iphone.call('create', { title: '  ' }), /needs a title/);
  assert.throws(() => iphone.call('done', 'missing'), /No such card/);
  const before = iphone.disk.text;
  iphone.call('create', { title: 'Steps', subtasks: [{ title: 'One' }] });
  assert.throws(() => iphone.call('toggleSubtask', iphone.card('Steps').id, 0, 'Two'), /changed on another device/);
  assert.notEqual(iphone.disk.text, before);
  assert.equal(iphone.card('Steps').subtasks[0].done, false);
});
