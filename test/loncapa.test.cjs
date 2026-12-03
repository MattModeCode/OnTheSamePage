'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseDue, parseNavRows, studentRoles } = require('../src/sync/loncapa/parse.cjs');
const { runLoncapaSync, summarize } = require('../src/sync/loncapa/sync.cjs');
const { ingestLoncapa, courseForLoncapa } = require('../src/board/ingest.cjs');
const { openBoard } = require('../src/board/store.cjs');

// Sunday 1 November 2026, noon, local time.
const NOW = new Date(2026, 10, 1, 12, 0);
const local = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()];

test('reads every way LON-CAPA writes a due date', () => {
  assert.deepEqual(local(parseDue('today at 11:59 pm', NOW)), [2026, 11, 1, 23, 59]);
  assert.deepEqual(local(parseDue('tomorrow at 9:00 am', NOW)), [2026, 11, 2, 9, 0]);
  assert.deepEqual(local(parseDue('Thursday at 11:59 pm', NOW)), [2026, 11, 5, 23, 59]);
  assert.deepEqual(local(parseDue('last Friday at 5:00 pm', NOW)), [2026, 10, 30, 17, 0]);
  assert.deepEqual(local(parseDue('Thu, Nov 12 at 11:59 pm', NOW)), [2026, 11, 12, 23, 59]);
  assert.deepEqual(local(parseDue('Jan 8, 2027 at 10:00 am', NOW)), [2027, 1, 8, 10, 0]);
  assert.equal(parseDue('in 3 hours', NOW).getTime(), NOW.getTime() + 3 * 3600e3);
  assert.equal(parseDue('whenever', NOW), null);
});

test('keeps due rows and skips opening dates', () => {
  const rows = [
    { cells: ['', 'Homework 1', 'Was due last Friday at 11:59 pm'], link: 'Homework 1' },
    { cells: ['', 'Homework 2: Kinematics', 'Due Thursday at 11:59 pm'], link: 'Homework 2: Kinematics' },
    { cells: ['', 'Homework 3', 'Open Nov 9 at 9:00 am'], link: 'Homework 3' },
    { cells: ['Title', 'Status'], link: '' },
    { cells: ['', 'Quiz 1', 'Due Thu, Nov 19 at 11:59 pm'], link: '' },
  ];
  const items = parseNavRows(rows, { now: NOW, source: 'https://x/adm/navmaps', page: 'PHYSICS 1D03' });
  assert.deepEqual(items.map((item) => item.title), ['Homework 1', 'Homework 2: Kinematics', 'Quiz 1']);
  assert.equal(items[2].kind, 'quiz');
  assert.deepEqual(local(new Date(items[1].dueAt)), [2026, 11, 5, 23, 59]);
});

test('finds student roles in the Select buttons on the roles page', () => {
  const base = 'https://loncapa.physics.mcmaster.ca/adm/roles';
  const button = (role) => `<input type="button" value="Select" onclick="javascript:enterrole(this.form,'${role}','x');">`;
  const roles = studentRoles([button('st./macphys/abc123'), button('st./macphys/abc123'), button('au./macphys/')].join(''), base);
  assert.deepEqual(roles.map((role) => role.role), ['st./macphys/abc123']);
  const url = new URL(roles[0].url);
  assert.equal(url.origin + url.pathname, base);
  assert.equal(url.searchParams.get('newrole'), 'st./macphys/abc123');
});

// The real course contents page (names scrubbed), turned into rows the way the in-page reader does.
function rowsFromHtml(html) {
  const text = (value) => value.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  return [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(([, row]) => ({
    cells: [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) => text(cell)), link: '',
  }));
}

test('folds the problems of each folder on the real contents page into one deadline', () => {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'loncapa-navmaps.html'), 'utf8');
  const items = parseNavRows(rowsFromHtml(html), { now: NOW, page: 'Course Contents' });
  assert.deepEqual(items.map((item) => [item.title, local(new Date(item.dueAt))]), [
    ['practice assignment', [2026, 12, 20, 23, 59]],
    ['assignment 6', [2026, 11, 8, 23, 59]],
  ]);
});

function fakeSite(pages) {
  const visited = [];
  return { visited, visit: async (url) => { visited.push(url); return { url, rows: [], links: [], html: '<p></p>', ...(pages[url] || {}) }; } };
}

const ORIGIN = 'https://loncapa.physics.mcmaster.ca';

test('selects each course, reads its contents and records deadlines', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loncapa-'));
  const site = fakeSite({
    [`${ORIGIN}/adm/roles`]: { html: `<input onclick="enterrole(this.form,'st./macphys/p1','b')">` },
    [`${ORIGIN}/adm/navmaps?showOnlyHomework=1`]: { title: 'Course Contents', rows: [{ cells: ['HW 1', 'Due Thursday at 11:59 pm'], link: 'HW 1' }] },
  });
  const options = { visit: site.visit, home: `${ORIGIN}/adm/roles`, ledgerFile: path.join(dir, 'items.json'), captureDir: path.join(dir, 'captures'), now: () => NOW };
  const result = await runLoncapaSync(options);
  assert.equal(site.visited.length, 3);
  assert.match(site.visited[1], /selectrole=1&newrole=st\.%2Fmacphys%2Fp1/);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].page, 'Course Contents');
  assert.equal(result.added.length, 1);
  assert.match(summarize(result), /1 deadlines, 1 new/);
  assert.ok(fs.existsSync(path.join(dir, 'captures', 'page-1.html')));
  const again = await runLoncapaSync(options);
  assert.equal(again.added.length, 0);
});

test('falls back to the full contents page and refuses a signed-out session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loncapa-'));
  const site = fakeSite({ [`${ORIGIN}/adm/navmaps`]: { rows: [{ cells: ['Lab 2', 'Due today at 5:00 pm'], link: 'Lab 2' }] } });
  const result = await runLoncapaSync({ visit: site.visit, home: `${ORIGIN}/adm/roles`, ledgerFile: path.join(dir, 'i.json'), captureDir: path.join(dir, 'c'), now: () => NOW });
  assert.deepEqual(result.items.map((item) => item.title), ['Lab 2']);
  const out = fakeSite({ [`${ORIGIN}/adm/roles`]: { signedOut: true } });
  await assert.rejects(runLoncapaSync({ visit: out.visit, home: `${ORIGIN}/adm/roles`, ledgerFile: path.join(dir, 'i.json'), captureDir: path.join(dir, 'c') }), (error) => error.expired === true && /Not signed in/.test(error.message));
});

test('LON-CAPA items land on the board under the configured physics course', () => {
  const config = { courses: [{ code: 'PHYSICS 1D03' }, { code: 'MATH 1ZA3' }], loncapa: { course: 'PHYSICS 1D03' } };
  assert.equal(courseForLoncapa({ page: 'Course Contents', title: 'HW 1' }, config), 'PHYSICS 1D03');
  const board = openBoard(':memory:');
  const changes = ingestLoncapa(board, [{ title: 'HW 1', page: 'Course Contents', kind: 'assignment', dueAt: new Date(2026, 10, 5, 23, 59).toISOString() }], config, NOW);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].card.course, 'PHYSICS 1D03');
  assert.equal(changes[0].card.source, 'loncapa');
  board.close();
});
