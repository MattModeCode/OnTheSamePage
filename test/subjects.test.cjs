'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { resolveCourse } = require('../src/board/course.cjs');
const { openBoard } = require('../src/board/store.cjs');
const { ingestAvenue, ingestChildsMath, ingestLoncapa } = require('../src/board/ingest.cjs');
const { runChildsMathSync } = require('../src/sync/childsmath/sync.cjs');
const { runLoncapaSync } = require('../src/sync/loncapa/sync.cjs');
const { openNotices } = require('../src/notices/store.cjs');
const { importAvenueNotices } = require('../src/notices/avenue.cjs');
const { addTickets } = require('../src/ai/ticket.cjs');
const { createServer } = require('../src/mcp.cjs');
const { loadOrCreateToken } = require('../src/board/token.cjs');
const { toReplica } = require('../src/replica/merge.cjs');
const { teamsAdapter } = require('../src/connectors/sync.cjs');

const NOW = new Date('2026-10-28T12:00:00Z');
const DUE = '2026-11-04T17:00:00.000Z';
const ORIGIN = 'https://classroom.example';
const PATH_ZC = `${ORIGIN}/childsa/forms/1zcStuff/student_admin.php`;
const PATH_ZA = `${ORIGIN}/childsa/forms/workshop/student_admin.php`;
const COURSES = [{ code: 'MATH 1ZC3' }, { code: 'MATH 1ZA3' }];
const PHYSICS = [{ code: 'PHYS 1D03' }, { code: 'PHYS 1E03' }];

for (const [name, item, config, expected] of [
  ['spaced', { title: 'MATH 1ZC3 Quiz' }, {}, 'MATH 1ZC3'],
  ['joined', { title: 'Math1ZC3 Quiz' }, {}, 'MATH 1ZC3'],
  ['bare lowercase', { title: 'Quiz for 1zc3' }, {}, 'MATH 1ZC3'],
  ['hyphenated', { title: 'MATH-1ZA3 Quiz' }, {}, 'MATH 1ZA3'],
  ['encoded item URL', { url: `${ORIGIN}/course/MATH%201ZA3/quiz` }, {}, 'MATH 1ZA3'],
  ['URL course parameter', { url: `${ORIGIN}/quiz?course=Math1ZC3` }, {}, 'MATH 1ZC3'],
  ['item over page and config', { title: 'Math1ZC3 Quiz', pageUrl: PATH_ZA }, { childsMath: { course: 'MATH 1ZA3' } }, 'MATH 1ZC3'],
  ['page path over config', { pageUrl: PATH_ZC }, { childsMath: { course: 'MATH 1ZA3' } }, 'MATH 1ZC3'],
  ['heading', { heading: 'Math 1ZA3 fall workshop' }, {}, 'MATH 1ZA3'],
  ['cross-listed tab', { page: 'Math 1A03/1ZA3 F26 - Admin' }, { courses: COURSES }, 'MATH 1ZA3'],
  ['cross-listed tab with no enrolment or mapping', { page: 'Math 1A03/1ZA3 F26 - Admin' }, {}, 'Math'],
  ['cross-listed tab with an identifiable path', { page: 'Math 1A03/1ZA3 F26 - Admin', pageUrl: PATH_ZC.replace('1zcStuff', '1zaStuff') }, {}, 'MATH 1ZA3'],
  ['both cross-listed codes enrolled', { page: 'Math 1A03/1ZA3 F26' }, { courses: [...COURSES, { code: 'MATH 1A03' }] }, 'Math'],
  ['two item codes stay ambiguous', { title: 'Math1ZC3 and Math1ZA3 quiz' }, { childsMath: { course: 'MATH 1ZA3' } }, 'Math'],
  ['two known math courses', {}, { courses: COURSES }, 'Math'],
  ['embedded substring is no match', { title: 'Assignment ref21zc3x' }, {}, 'Math'],
  ['one followed page', {}, { courses: COURSES, followedCourseApps: { childsmath: [PATH_ZC] } }, 'MATH 1ZC3'],
  ['two followed pages', {}, { courseOptions: [{ label: 'Math 1ZA3' }, { id: PATH_ZC }] }, 'Math'],
  ['one opaque tab of two', {}, { courseOptions: [{ label: 'Math 1ZA3' }, { id: PATH_ZA }] }, 'Math'],
  ['LON-CAPA role text', { source: 'loncapa', role: 'st./macphys/1e03' }, { courses: PHYSICS }, 'PHYS 1E03'],
  ['LON-CAPA title alias with known spelling', { source: 'loncapa', page: 'PHYS1D03 Workshop' },
    { knownCourses: [{ code: 'PHYSICS 1D03' }] }, 'PHYSICS 1D03'],
  ['LON-CAPA one enrolment', { source: 'loncapa' }, { knownCourses: PHYSICS.slice(0, 1) }, 'PHYS 1D03'],
  ['LON-CAPA multiple physics courses', { source: 'loncapa' }, { courses: PHYSICS }, 'Physics'],
  ['LON-CAPA with no physics enrolment', { source: 'loncapa' }, { courses: COURSES }, 'Physics'],
  ['manual course wins', { source: 'manual', course: 'My subject', title: 'MATH 1ZA3' }, {}, 'My subject'],
  ['manual title has no clue', { source: 'manual', title: 'Buy folders' }, { courses: COURSES }, ''],
]) {
  test(`course inference: ${name}`, () => assert.equal(resolveCourse({ source: 'childsmath', ...item }, config), expected));
}

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-subjects-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("Child's Math sync sends each course page's subject to the board without configuration", async (t) => {
  const dir = directory(t);
  const board = openBoard(':memory:');
  t.after(() => board.close());
  const home = `${ORIGIN}/home`;
  const rows = [['Assignment 1', 'Due 2026-11-04 17:00']];
  const pages = {
    [home]: { title: 'Home', links: [{ href: PATH_ZC, text: 'Assignments A' }, { href: PATH_ZA, text: 'Assignments B' }] },
    [PATH_ZC]: { title: 'Student Admin Page', rows },
    [PATH_ZA]: { title: 'Student Admin Page', heading: 'Math1ZA3 fall workshop', rows },
  };
  const result = await runChildsMathSync({
    home, visit: async (url) => ({ url, ...pages[url] }),
    ledgerFile: path.join(dir, 'items.json'), captureDir: path.join(dir, 'captures'), now: () => NOW,
  });
  assert.deepEqual(ingestChildsMath(board, result.items, { courseOptions: result.courseOptions }, NOW)
    .map(({ card }) => card.course), ['MATH 1ZC3', 'MATH 1ZA3']);
});

test('LON-CAPA sync keeps role titles separate even for identical homework rows', async (t) => {
  const dir = directory(t);
  const board = openBoard(':memory:');
  t.after(() => board.close());
  const home = `${ORIGIN}/adm/roles`;
  const html = PHYSICS.map(({ code }, i) => `<tr><td>${code} Workshop</td>
    <td><input onclick="enterrole(this.form,'st./macphys/workshop${i}','b')"></td></tr>`).join('');
  const result = await runLoncapaSync({
    home,
    visit: async (url) => url === home ? { url, html } : {
      url, title: 'Course Contents', rows: [{ cells: ['Homework 1', 'Due 2026-11-04 17:00'], link: 'Homework 1' }],
    },
    ledgerFile: path.join(dir, 'items.json'), captureDir: path.join(dir, 'captures'), now: () => NOW,
  });
  assert.deepEqual(ingestLoncapa(board, result.items, { courseOptions: result.courseOptions }, NOW)
    .map(({ card }) => card.course), ['PHYS 1D03', 'PHYS 1E03']);
});

test('LON-CAPA uses a known physics enrolment or displays Physics', (t) => {
  let knownCourses = [];
  const board = openBoard(':memory:', { getCourseConfig: () => ({ knownCourses }) });
  t.after(() => board.close());
  const item = { page: 'Course Contents', title: 'Homework 3', dueAt: DUE };
  const [{ card }] = ingestLoncapa(board, [item], {}, NOW);
  assert.equal(card.course, 'Physics');
  knownCourses = PHYSICS.slice(0, 1);
  const [change] = ingestLoncapa(board, [item], {}, NOW);
  assert.equal(change.card.id, card.id);
  assert.equal(change.card.course, 'PHYS 1D03');
});

test('Brightspace assignments, quizzes, calendar events and notice deadlines get subjects', (t) => {
  const board = openBoard(':memory:', { getCourseConfig: () => ({ knownCourses: [{ orgUnitId: '74', code: 'MATH 1ZA3' }] }) });
  const notices = openNotices(':memory:');
  t.after(() => { board.close(); notices.close(); });
  const deadlines = [
    { id: 'dropbox-1', orgUnitId: '74', title: 'Worksheet 1' },
    { id: 'quiz-1', orgUnitId: '75', title: 'MATH-1ZC3 Quiz 2' },
    { id: 'calendar-1', orgUnitId: '76', title: 'Revision session', url: `${ORIGIN}/math-1za3/calendar` },
  ].map((item) => ({ ...item, dueAt: DUE }));
  assert.deepEqual(ingestAvenue(board, deadlines, NOW).map(({ card }) => card.course),
    ['MATH 1ZA3', 'MATH 1ZC3', 'MATH 1ZA3']);

  const result = importAvenueNotices({ board, notices, now: NOW, sources: [{
    noticeKey: 'avenue:77:news-1', title: 'Workshop registration', text: 'Registration for Math1ZC3. Due: 2026-11-04 17:00Z',
  }] });
  assert.equal(result.cards[0].card.course, 'MATH 1ZC3');
});

test('manual tickets, AI imports and the MCP import route share inference and deduplication', async (t) => {
  const board = openBoard(':memory:');
  t.after(() => board.close());
  assert.equal(board.create({ title: '1zc3 practice' }).course, 'MATH 1ZC3');

  const ai = { title: 'Math1ZA3 reading' };
  const [result] = await addTickets([ai], (ticket) => board.createImported(ticket));
  assert.equal(result.card.course, 'MATH 1ZA3');
  assert.equal(board.createImported(ai), null);

  const dir = directory(t);
  loadOrCreateToken(dir);
  const mcp = createServer({
    directory: dir,
    fetchFn: async (url, { method, body }) => {
      assert.equal(method, 'POST');
      assert.equal(new URL(url).pathname, '/cards/import');
      return new Response(JSON.stringify({ card: board.createImported(JSON.parse(body)) }), { status: 201 });
    },
  });
  const reply = await mcp(JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'create_tickets', arguments: { tickets: [{ title: 'PHYS-1D03 exercise' }] } },
  }));
  const [ticket] = JSON.parse(reply.result.content[0].text);
  assert.equal(ticket.outcome, 'added');
  assert.equal(ticket.course, 'PHYS 1D03');
  assert.equal(board.get(ticket.id).course, 'PHYS 1D03');
});

test('legacy Echo cards and replicated imports infer subjects when metadata carries a code', (t) => {
  const board = openBoard(':memory:');
  t.after(() => board.close());
  assert.equal(board.upsertFromSource({
    source: 'echo', sourceKey: 'echo:legacy-lecture', title: 'MATH 1ZA3 Lecture',
  }).card.course, 'MATH 1ZA3');

  const peer = openBoard(':memory:');
  t.after(() => peer.close());
  const remote = toReplica(peer.create({ title: 'MATH 1ZC3 problem set' }));
  assert.deepEqual(board.applyReplica([{ ...remote, course: '' }]).changedIds, [remote.id]);
  assert.equal(board.get(remote.id).course, 'MATH 1ZC3');
});

test('Teams produces course-labelled notices', async (t) => {
  const notices = openNotices(':memory:');
  t.after(() => notices.close());
  const responses = {
    'me/joinedTeams?$select=id,displayName': [{ id: 'team', displayName: 'MATH 1ZA3' }],
    'teams/team/channels?$select=id,displayName': [{ id: 'channel', displayName: 'Workshops' }],
    'teams/team/channels/channel/messages?$top=50': [{
      id: 'post', messageType: 'message', subject: 'Review session', body: { content: 'Bring a question.' },
    }],
  };
  const posts = await teamsAdapter(async (route) => ({ data: { value: responses[route] } })).posts(['team']);
  for (const post of posts) notices.upsertFromSource(post);
  assert.deepEqual(notices.list().map(({ course }) => course), ['MATH 1ZA3']);
});

test('backfill repairs only empty legacy subjects and is idempotent across restarts', (t) => {
  const file = path.join(directory(t), 'board.db');
  const getCourseConfig = () => ({ knownCourses: PHYSICS });
  const board = openBoard(file);
  const math = board.upsertFromSource({ source: 'childsmath', sourceKey: 'childsmath:student admin page|assignment 1', title: 'Assignment 1', dueAt: DUE }).card;
  const physics = board.upsertFromSource({ source: 'loncapa', sourceKey: 'loncapa:contents|homework 1', title: 'Homework 1', dueAt: DUE }).card;
  const manual = board.create({ title: 'MATH 1ZA3 reading', course: 'My manual subject', dueAt: DUE });
  const unknown = board.create({ title: 'Buy folders' });
  board.setCalendarEvent(math.id, 'existing-event');
  board.markDone(math.id);
  board.close();

  const db = new DatabaseSync(file);
  // Reproduce rows written by the old resolver before opening the board with the new one.
  db.prepare("UPDATE cards SET course = '' WHERE id IN (?, ?)").run(math.id, physics.id);
  db.close();
  const reopened = openBoard(file, { getCourseConfig, now: () => NOW });
  const ledger = new Map([[math.sourceKey, { page: 'Student Admin Page', source: PATH_ZC }]]);
  assert.deepEqual(new Set(reopened.backfillCourses(ledger)), new Set([math.id, physics.id]));
  assert.equal(reopened.get(math.id).course, 'MATH 1ZC3');
  assert.equal(reopened.get(math.id).calendarEventId, 'existing-event');
  assert.equal(reopened.get(math.id).status, 'done');
  assert.equal(reopened.get(physics.id).course, 'Physics');
  assert.deepEqual(reopened.get(manual.id), manual);
  assert.deepEqual(reopened.get(unknown.id), unknown);
  assert.deepEqual(reopened.backfillCourses(ledger), []);
  reopened.close();
});
