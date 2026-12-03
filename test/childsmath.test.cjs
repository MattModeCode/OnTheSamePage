'use strict';

// The rows below are synthetic: the real Child's Math markup is only visible when signed in,
// so these pin the parser's behaviour, not the site's layout.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { parseDate, parseRows, assignmentRows, discoverLinks } = require('../src/sync/childsmath/parse.cjs');
const { runChildsMathSync } = require('../src/sync/childsmath/sync.cjs');

const NOW = new Date(2026, 9, 28, 12, 0);
const local = (iso) => { const d = new Date(iso); return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]; };

test('reads ISO, month-first and day-first dates with and without times', () => {
  assert.deepEqual(local(parseDate('Due 2026-11-04 17:30', NOW)), [2026, 11, 4, 17, 30]);
  assert.deepEqual(local(parseDate('Oct 30, 2026 at 11:59 PM', NOW)), [2026, 10, 30, 23, 59]);
  assert.deepEqual(local(parseDate('30 October 2026 9:05 am', NOW)), [2026, 10, 30, 9, 5]);
  assert.deepEqual(local(parseDate('November 3rd', NOW)), [2026, 11, 3, 23, 59], 'no time means end of day');
  assert.deepEqual(local(parseDate('12:00 pm on Nov 9', NOW)), [2026, 11, 9, 12, 0]);
});

test('picks the year nearest today when none is written', () => {
  assert.equal(parseDate('Jan 12', NOW).getFullYear(), 2027);
  assert.equal(parseDate('Sep 20', NOW).getFullYear(), 2026);
});

test('rejects text without a real date', () => {
  assert.equal(parseDate('Assignment 4', NOW), null);
  assert.equal(parseDate('Feb 31, 2026', NOW), null);
  assert.equal(parseDate('', NOW), null);
});

test('keeps rows that have a name and a date, and drops headers and undated rows', () => {
  const items = parseRows([
    ['Assignment', 'Due'],
    ['Assignment 4', 'Oct 30, 2026 11:59 PM', 'open'],
    ['Midterm 2', '2026-11-12 18:00'],
    ['Quiz 3', 'Nov 5'],
    ['Reading week', ''],
    ['Nov 6', 'Nov 7'],
  ], { now: NOW });
  assert.deepEqual(items.map((item) => [item.title, item.kind]), [['Assignment 4', 'assignment'], ['Midterm 2', 'midterm'], ['Quiz 3', 'quiz']]);
});

test('follows only same-site links that look like deadlines', () => {
  const links = [
    { text: 'Assignments', href: '/childsa/forms/assignments.php' },
    { text: 'Assignments again', href: '/childsa/forms/assignments.php#top' },
    { text: 'Logout', href: '/childsa/forms/logout.php' },
    { text: 'Quiz list', href: 'https://elsewhere.example/quiz' },
    { text: 'Forum', href: '/childsa/forms/forum.php' },
  ];
  assert.deepEqual(discoverLinks(links, 'https://www.childsmath.ca/childsa/forms/main_intro.php'), ['https://www.childsmath.ca/childsa/forms/assignments.php']);
});

async function setup() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ots-cm-'));
  return { ledgerFile: path.join(directory, 'items.json'), captureDir: path.join(directory, 'captures') };
}

const HOME = 'https://www.childsmath.ca/childsa/forms/main_intro.php';
const LIST = 'https://www.childsmath.ca/childsa/forms/assignments.php';
function site(dueText) {
  const pages = {
    [HOME]: { url: HOME, title: 'Home', rows: [], links: [{ text: 'Assignments', href: LIST }], html: '<p>home</p>' },
    [LIST]: { url: LIST, title: 'MATH 1ZC3', rows: [['Assignment 4', dueText]], links: [], html: '<table></table>' },
  };
  return async (url) => pages[url];
}

test('records new deadlines, notices a moved one, and ignores an unchanged one', async () => {
  const paths = await setup();
  const first = await runChildsMathSync({ ...paths, home: HOME, visit: site('Oct 30, 2026 11:59 PM'), now: () => NOW });
  assert.equal(first.added.length, 1);
  const same = await runChildsMathSync({ ...paths, home: HOME, visit: site('Oct 30, 2026 11:59 PM'), now: () => NOW });
  assert.equal(same.added.length + same.changed.length, 0);
  const moved = await runChildsMathSync({ ...paths, home: HOME, visit: site('Nov 2, 2026 11:59 PM'), now: () => NOW });
  assert.equal(moved.changed.length, 1);
  const ledger = JSON.parse(await fs.readFile(paths.ledgerFile, 'utf8'));
  assert.ok(Object.values(ledger.items)[0].previousDueAt);
});

test('saves the pages it read, and says so when it recognises nothing', async () => {
  const paths = await setup();
  const logs = [];
  const result = await runChildsMathSync({ ...paths, home: HOME, visit: site('TBA'), log: (message) => logs.push(message), now: () => NOW });
  assert.equal(result.items.length, 0);
  assert.ok(logs.some((line) => line.includes('no dated items')));
  assert.match(await fs.readFile(path.join(paths.captureDir, 'page-1.html'), 'utf8'), /^<!-- https:\/\/www\.childsmath\.ca/);
});

test('stops when the session has been signed out', async () => {
  const paths = await setup();
  const signedOut = async () => ({ url: 'https://www.childsmath.ca/childsa/forms/main_intro.php', signedOut: true, rows: [], links: [] });
  await assert.rejects(runChildsMathSync({ ...paths, home: HOME, visit: signedOut }), (error) => error.expired === true && /Not signed in/.test(error.message));
});

test('a course page that comes back signed out stops the sync instead of being skipped', async () => {
  const paths = await setup();
  const pages = {
    [HOME]: { url: HOME, title: 'Home', rows: [], links: [{ text: 'Assignments', href: LIST }], html: '' },
    [LIST]: { url: 'https://www.childsmath.ca/?disconnect=1', signedOut: true, rows: [], links: [], html: '' },
  };
  await assert.rejects(runChildsMathSync({ ...paths, home: HOME, visit: async (url) => pages[url], now: () => NOW }), (error) => error.expired === true && /signed out during the sync/.test(error.message));
  await assert.rejects(fs.access(paths.ledgerFile), 'nothing is recorded from a half-read site');
});

test('follows the course pages linked by name and labels their items with the course', async () => {
  const paths = await setup();
  const base = 'https://www.childsmath.ca/childsa/forms/';
  const course = 'https://www.childsmath.ca/childsa/forms/1zcStuff/student_admin.php';
  const pages = {
    [HOME]: { url: HOME, title: 'childsmath Intro Page', rows: [], links: [{ text: 'Math 1ZC3 F26', href: '1zcStuff/student_admin.php' }, { text: 'Log Out', href: `${base}main_logout.php` }], html: '' },
    [course]: { url: course, title: 'Admin', rows: [['Assignment 4', 'Oct 30, 2026 11:59 PM']], links: [], html: '' },
  };
  const result = await runChildsMathSync({ ...paths, home: HOME, visit: async (url) => pages[url], now: () => NOW });
  assert.equal(result.items.length, 1);
  assert.match(result.items[0].page, /Math 1ZC3 F26/);
});

test('reads dated work from the assignment-link lines of a real course page', async () => {
  const html = await fs.readFile(path.join(__dirname, 'fixtures', 'childsmath-course.html'), 'utf8');
  const items = parseRows(assignmentRows(html), { now: NOW });
  assert.deepEqual(items.map((item) => [item.title, item.kind, local(item.dueAt)]), [
    ['Assignment #3', 'assignment', [2026, 10, 31, 23, 59]],
    ['Matlab Lab #3', 'lab', [2026, 11, 7, 23, 59]],
  ]);
});

test('words that merely start like a month are not dates, and the due cell is the deadline', () => {
  const { parseDate, parseRows } = require('../src/sync/childsmath/parse.cjs');
  const now = new Date('2026-10-28T12:00:00');
  assert.equal(parseDate('Assignment 4 (5 marks)', now), null);
  assert.equal(parseDate('Decimal 5', now), null);
  assert.equal(parseDate('Market 12', now), null);
  const items = parseRows([['Assignment 4 (5 marks)', '(Due date: Nov 2, 2026 11:59 pm)']], { now });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'Assignment 4 (5 marks)');
  assert.equal(new Date(items[0].dueAt).getDate(), 2);
});
