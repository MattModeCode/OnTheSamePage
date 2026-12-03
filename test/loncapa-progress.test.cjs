'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseDue, parseNavRows, studentRoles, READ_LONCAPA_ROW_ICONS } = require('../src/sync/loncapa/parse.cjs');

// Sunday 1 November 2026, noon, local time.
const NOW = new Date(2026, 10, 1, 12, 0);
const DUE = 'Due by Sunday, Nov 8 at 11:59 pm (EST)';

const folder = (name) => ({ cells: [name], link: name, icons: ['navmap.folder.open.gif'] });
const problem = (name, icons, due = DUE) => ({ cells: [name, due], link: name, icons });
const items = (rows) => parseNavRows(rows, { now: NOW, page: 'Course Contents' });
const progressOf = (rows) => items(rows).map(({ title, progressDone, progressTotal }) => [title, progressDone, progressTotal]);

test('a folder with every problem correct is n/n', () => {
  const rows = [folder('assignment 1'), ...['a', 'b', 'c'].map((n) => problem(`${n}.problem`, ['problem.gif', 'navmap.correct.gif']))];
  assert.deepEqual(progressOf(rows), [['assignment 1', 3, 3]]);
});

test('a mixed folder counts only the solved problems', () => {
  const rows = [
    folder('assignment 2'),
    problem('a.problem', ['navmap.correct.gif']),
    problem('b.problem', ['navmap.wrong.gif']),
    problem('c.problem', ['navmap.open.gif']),
    problem('d.problem', ['navmap.partial.gif']),
    problem('e.problem', ['navmap.ellipsis.gif']),
    problem('f.problem', ['navmap.closed.gif']),
    problem('g.problem', ['navmap.correct.gif']),
  ];
  assert.deepEqual(progressOf(rows), [['assignment 2', 2, 7]]);
});

test('a folder with nothing solved is 0/n, and rows without icons read as unsolved', () => {
  const rows = [folder('assignment 3'), problem('a.problem', ['navmap.open.gif']), problem('b.problem')];
  assert.deepEqual(progressOf(rows), [['assignment 3', 0, 2]]);
});

test('an excused problem counts as solved', () => {
  const rows = [folder('assignment 4'), problem('a.problem', ['navmap.excused.gif']), problem('b.problem', ['navmap.open.gif'])];
  assert.deepEqual(progressOf(rows), [['assignment 4', 1, 2]]);
});

test('a problem with several parts is still one problem', () => {
  const rows = [folder('assignment 5'), problem('a.problem (3 parts)', ['navmap.correct.gif']), problem('b.problem (2 parts)', ['navmap.wrong.gif'])];
  assert.deepEqual(progressOf(rows), [['assignment 5', 1, 2]]);
});

test('a status cell that says correct, excused or solved is the fallback when no icon says so', () => {
  const rows = [folder('assignment 6')];
  for (const [index, status] of ['Correct', 'Excused', 'Solved', 'Incorrect', 'Open'].entries()) {
    rows.push({ cells: [`p${index}.problem`, status, DUE], link: `p${index}.problem` });
  }
  assert.deepEqual(progressOf(rows), [['assignment 6', 3, 5]]);
});

test('a problem name that contains a status word does not count as solved by itself', () => {
  const rows = [folder('assignment 7'), problem('correct-answers.problem', ['navmap.open.gif'])];
  assert.deepEqual(progressOf(rows), [['assignment 7', 0, 1]]);
});

test('icon paths and case are tolerated', () => {
  const rows = [folder('assignment 8'), problem('a.problem', ['/adm/lonIcons/NAVMAP.CORRECT.GIF'])];
  assert.deepEqual(progressOf(rows), [['assignment 8', 1, 1]]);
});

test('problems not yet open still count toward the folder total', () => {
  const rows = [
    folder('assignment 9'),
    { cells: ['a.problem', 'Not yet open'], link: 'a.problem', icons: ['navmap.closed.gif'] },
    problem('b.problem', ['navmap.correct.gif']),
  ];
  assert.deepEqual(progressOf(rows), [['assignment 9', 1, 2]]);
});

test('titled resources not yet open (no due cell, any title) count toward the folder total', () => {
  const rows = [
    folder('assignment 11'),
    { cells: ['Kinematics warm-up', 'Open Nov 20 at 9:00 am'], link: 'Kinematics warm-up', icons: ['navmap.closed.gif'] },
    { cells: ['Lab prep quiz'], link: 'Lab prep quiz', icons: ['navmap.closed.gif'] },
    problem('c.problem', ['navmap.correct.gif']),
  ];
  assert.deepEqual(progressOf(rows), [['assignment 11', 1, 3]]);
});

test('a lone titled row with a folder icon still starts a new folder', () => {
  const rows = [folder('assignment 12'), problem('a.problem', ['navmap.correct.gif']), folder('Extra practice'), problem('b.problem', [])];
  assert.deepEqual(progressOf(rows), [['assignment 12', 1, 1], ['Extra practice', 0, 1]]);
});

test('partially correct, not correct and incorrect status text are not solved', () => {
  const rows = [folder('assignment 13')];
  for (const [index, status] of ['Partially correct', 'Not correct', 'Incorrect', 'Correct'].entries()) {
    rows.push({ cells: [`p${index}.problem`, status, DUE], link: `p${index}.problem` });
  }
  assert.deepEqual(progressOf(rows), [['assignment 13', 1, 4]]);
});

test('separate folders keep separate tallies and a loose problem stands alone', () => {
  const rows = [
    { cells: ['Quiz 1', 'Due Thu, Nov 19 at 11:59 pm'], link: 'Quiz 1', icons: ['navmap.correct.gif'] },
  ];
  const withFolders = [
    folder('assignment A'), problem('a.problem', ['navmap.correct.gif']), problem('b.problem', []),
    folder('assignment B'), problem('c.problem', ['navmap.correct.gif']),
  ];
  assert.deepEqual(progressOf(rows), [['Quiz 1', 1, 1]]);
  assert.deepEqual(progressOf(withFolders), [['assignment A', 1, 2], ['assignment B', 1, 1]]);
});

test('deadline fields are unchanged by progress, and inputs are not mutated', () => {
  const rows = [folder('assignment 10'), problem('a.problem', ['navmap.correct.gif'])];
  const before = JSON.stringify(rows);
  const [item] = items(rows);
  assert.equal(JSON.stringify(rows), before);
  assert.equal(item.title, 'assignment 10');
  assert.equal(item.kind, 'assignment');
  assert.equal(new Date(item.dueAt).getDate(), 8);
});

// The real contents page (names scrubbed): the same rows the in-page reader would produce, with icons.
function rowsFromHtml(html) {
  const text = (value) => value.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  return [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(([, row]) => ({
    cells: [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(([, cell]) => text(cell)),
    link: '',
    icons: [...row.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)].map(([, src]) => src.split('/').pop()),
  }));
}

test('the real contents page reads every open problem as unsolved', () => {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'loncapa-navmaps.html'), 'utf8');
  const found = items(rowsFromHtml(html));
  assert.deepEqual(found.map((item) => item.title), ['practice assignment', 'assignment 6']);
  for (const item of found) {
    assert.equal(item.progressDone, 0);
    assert.ok(item.progressTotal >= 1);
  }
  assert.equal(found[1].progressTotal, 8, 'one per "Due by Sunday, Nov 8" row');
});

test('the converter note tells the reader to collect icons', () => {
  assert.match(READ_LONCAPA_ROW_ICONS, /icons/);
});

// The parser tests that shipped with feat/loncapa, kept here so they run against the progress changes.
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
  const found = parseNavRows(rows, { now: NOW, source: 'https://x/adm/navmaps', page: 'PHYSICS 1D03' });
  assert.deepEqual(found.map((item) => item.title), ['Homework 1', 'Homework 2: Kinematics', 'Quiz 1']);
  assert.equal(found[2].kind, 'quiz');
  assert.deepEqual(local(new Date(found[1].dueAt)), [2026, 11, 5, 23, 59]);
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

test('folds the problems of each folder on the real contents page into one deadline', () => {
  const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'loncapa-navmaps.html'), 'utf8');
  const found = parseNavRows(rowsFromHtml(html).map(({ cells, link }) => ({ cells, link })), { now: NOW, page: 'Course Contents' });
  assert.deepEqual(found.map((item) => [item.title, local(new Date(item.dueAt))]), [
    ['practice assignment', [2026, 12, 20, 23, 59]],
    ['assignment 6', [2026, 11, 8, 23, 59]],
  ]);
});
