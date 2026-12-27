'use strict';

// Moving the pulling from one computer to another: A pulls and links to B, A's sources go off, and B pulls the same
// items. Nothing may be doubled, reopened or brought back. Invented data, temporary folders, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openBoard } = require('../src/board/store.cjs');
const { openNotices } = require('../src/notices/store.cjs');
const { importAvenueNotices } = require('../src/notices/avenue.cjs');
const { ingestAvenue, ingestChildsMath, ingestLoncapa } = require('../src/board/ingest.cjs');
const { createReplicator } = require('../src/replica/replicator.cjs');

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DAY_MS = 24 * 60 * 60 * 1000;

function world() {
  let ms = Date.UTC(2026, 9, 1, 12);
  const files = new Map();
  let writes = 0;
  const remote = {
    listDevices: async () => ({ files: [...files].map(([id, file]) => ({ id, sha: file.sha })) }),
    readDevice: async (id) => files.get(id) ?? null,
    writeDevice: async (id, text) => { files.set(id, { text, sha: `s${writes += 1}` }); },
  };
  const now = () => new Date(ms += 1000);
  const device = (deviceId, courses) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-handover-'));
    const board = openBoard(path.join(dir, 'board.db'), { deviceId, now, getCourseConfig: () => ({ courses }) });
    const notices = openNotices(path.join(dir, 'notices.db'), { deviceId, now });
    const link = createReplicator({ board, notices, remote, deviceId, getInfo: () => ({ name: deviceId[0], platform: 'test' }), now, setTimer: () => ({}), clearTimer: () => {} });
    return { board, notices, link };
  };
  return { device, now, wait: (days) => { ms += days * DAY_MS; } };
}

// What the sites report. `done` is LON-CAPA progress, so a later pull can report more.
const deadline = (id, title, dueAt, extra = {}) => ({ orgUnitId: '900001', id, course: 'CHEM 9Z03', title, dueAt, url: `https://avenue.example/${id}`, submittedAt: null, ...extra });
const DEADLINES = [
  deadline('dropbox-1', 'Lab report 1', '2026-10-05T03:59:00.000Z', { submittedAt: '2026-10-01T10:00:00.000Z' }),
  deadline('dropbox-2', 'Lab report 2', '2026-10-20T03:59:00.000Z'),
  deadline('quiz-1', 'Quiz 1', '2026-10-22T03:59:00.000Z'),
  deadline('calendar-1', 'Lab report 2 - Due', '2026-10-20T03:59:00.000Z'),
  deadline('dropbox-3', 'Design essay', '2026-10-25T03:59:00.000Z'),
];
const NOTICES = [
  { noticeKey: 'avenue-news:900001:1', course: 'CHEM 9Z03', title: 'Welcome', text: 'Welcome to the course.', postedAt: '2026-09-30T12:00:00.000Z', url: 'https://avenue.example/n1' },
  { noticeKey: 'avenue-news:900001:2', course: 'CHEM 9Z03', title: 'Safety form', text: 'Hand in the form. Due: October 16, 2026 at 5:00 PM EDT', postedAt: '2026-09-30T13:00:00.000Z', url: 'https://avenue.example/n2' },
];
const childsMath = [
  { page: 'MATH 9A03', source: 'https://childsmath.example/a', title: 'Assignment 1', kind: 'assignment', dueAt: '2026-10-09T03:59:00.000Z', progressDone: 1, progressTotal: 4 },
  { page: 'MATH 9A03', source: 'https://childsmath.example/a', title: 'Test 1', kind: 'midterm', dueAt: '2026-10-28T23:00:00.000Z' },
];
const loncapa = (done) => [{ page: 'Homework', pageKey: 'phys-hw', source: 'https://loncapa.example/hw', title: 'Problem set 3', kind: 'assignment', dueAt: '2026-10-18T03:59:00.000Z', progressDone: done, progressTotal: 10 }];

function pull({ board, notices }, now, done = 2) {
  return [
    ...ingestAvenue(board, DEADLINES, now()), ...ingestChildsMath(board, childsMath, {}, now()), ...ingestLoncapa(board, loncapa(done), {}, now()),
    ...importAvenueNotices({ sources: NOTICES, notices, board, now: now() }).cards,
  ];
}

const view = ({ board, notices }) => ({
  cards: board.list().map(({ id, sourceKey, course, title, status, dueAt, duePinned, subtasks }) => ({ id, sourceKey, course, title, status, dueAt, duePinned, subtasks: subtasks.map((s) => s.title) })),
  notices: notices.list().map(({ id, title, status }) => ({ id, title, status })),
});
const cardOf = ({ board }, title) => board.list().find((card) => card.title === title);

for (const courses of [[{ code: 'CHEM 9Z03' }, { code: 'MATH 9A03' }], []]) {
  test(`B takes over the pulling and nothing doubles (${courses.length ? 'same' : 'no'} course list on B)`, async () => {
    const { device, now, wait } = world();
    const a = device(A, [{ code: 'CHEM 9Z03' }, { code: 'MATH 9A03' }]);
    const b = device(B, courses);
    // Typed in by hand before the site had it, so the site's item takes this card over.
    a.board.create({ title: 'Design essay', course: 'CHEM 9Z03', dueAt: '2026-10-25T03:59:00.000Z' });
    pull(a, now);
    a.board.markDone(cardOf(a, 'Quiz 1').id);
    a.board.patch(cardOf(a, 'Assignment 1').id, { dueAt: '2026-10-11T03:59:00.000Z' });
    a.board.patch(cardOf(a, 'Test 1').id, { title: 'Test 1 in the gym', subtasks: [{ title: 'Review notes' }] });
    a.notices.dismiss(a.notices.list().find((notice) => notice.title === 'Welcome').id);
    await a.link.start();
    await b.link.start();
    const before = view(a);
    assert.equal(before.cards.length, 8);
    assert.equal(before.notices.length, 2);
    assert.deepEqual(view(b), before);

    // A's sources are off from here on. B pulls for the first time nine days later, when one deadline is long past.
    wait(9);
    assert.deepEqual(pull(b, now).map((change) => change.change), []);
    await b.link.syncNow();
    await a.link.syncNow();
    assert.deepEqual(view(b), before);
    assert.deepEqual(view(a), before);

    // B's later pulls reach A, and A can still change tickets.
    pull(b, now, 5);
    a.board.markDone(cardOf(a, 'Lab report 2').id);
    await a.link.syncNow();
    await b.link.syncNow();
    await a.link.syncNow();
    assert.equal(cardOf(a, 'Problem set 3').progressDone, 5);
    pull(b, now, 5);
    assert.equal(cardOf(b, 'Lab report 2').status, 'done');
    assert.deepEqual([view(a).cards.length, view(b).cards.length], [8, 8]);
  });
}

test('B pulls before its first link with A: both still end with one card per deadline', async () => {
  const { device, now } = world();
  const a = device(A, []);
  const b = device(B, []);
  a.board.create({ title: 'Design essay', course: 'CHEM 9Z03', dueAt: '2026-10-25T03:59:00.000Z' });
  pull(a, now);
  a.board.markDone(cardOf(a, 'Quiz 1').id);
  await a.link.start();
  pull(b, now);
  await b.link.start();
  await a.link.syncNow();
  await b.link.syncNow();
  assert.equal(view(a).cards.length, 8);
  assert.deepEqual(view(b), view(a));
  assert.equal(cardOf(b, 'Quiz 1').status, 'done');
});
