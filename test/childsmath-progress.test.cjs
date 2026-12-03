'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parseRows, assignmentRows, assignmentProgress } = require('../src/sync/childsmath/parse.cjs');

const NOW = new Date(2026, 9, 28, 12, 0);
const PAGE = 'https://www.childsmath.ca/childsa/forms/1zcStuff/student_admin.php';
const html = fs.readFileSync(path.join(__dirname, 'fixtures', 'childsmath-progress.html'), 'utf8');
const byTitle = (items) => Object.fromEntries(items.map((item) => [item.title, item]));

test('reads the progress bar that follows each open assignment', () => {
  const progress = assignmentProgress(html);
  assert.deepEqual(progress.get('Assignment #8'), { done: 0, total: 9 });
  assert.deepEqual(progress.get('Assignment #9'), { done: 9, total: 9 });
});

test('ignores malformed fractions: zero total and done above total', () => {
  const progress = assignmentProgress(html);
  assert.equal(progress.has('Matlab Lab #4'), false);
  assert.equal(progress.has('Quiz #5'), false);
});

test('gives closed, bar-less and greyed-out assignments no progress', () => {
  const progress = assignmentProgress(html);
  for (const title of ['Assignment #0', 'Assignment #12', 'Assignment #13']) assert.equal(progress.has(title), false, title);
});

test('a line never borrows the bar of the line after it', () => {
  const two = '<div class="assignment-link"><a href="a.php">A</a> (Due date: Nov 5)</div>'
    + '<div class="assignment-link"><a href="b.php">B</a> (Due date: Nov 6)</div><div class="assignmentProgress"><span class="assignmentProgressText">1/2</span></div>';
  assert.deepEqual([...assignmentProgress(two)], [['B', { done: 1, total: 2 }]]);
});

test('a bar separated from its line by other markup is not attributed to it', () => {
  const apart = '<div class="assignment-link"><a href="a.php">A</a> (Due date: Nov 5)</div><p>note</p><div class="assignmentProgress"><span class="assignmentProgressText">1/2</span></div>';
  assert.equal(assignmentProgress(apart).size, 0);
});

test('parseRows items carry progress and an absolute url, and omit progress when invalid', () => {
  const items = byTitle(parseRows(assignmentRows(html), { now: NOW, source: PAGE }));
  assert.equal(items['Assignment #8'].progressDone, 0);
  assert.equal(items['Assignment #8'].progressTotal, 9);
  assert.equal(items['Assignment #8'].url, 'https://www.childsmath.ca/childsa/forms/1zcStuff/onlineform_2.php?assign=8');
  assert.equal(items['Assignment #9'].progressDone, 9);
  assert.equal(items['Assignment #9'].progressTotal, 9);
  for (const title of ['Matlab Lab #4', 'Quiz #5', 'Assignment #12']) {
    assert.equal('progressDone' in items[title], false, title);
    assert.equal('progressTotal' in items[title], false, title);
    assert.match(items[title].url, /onlineform_2\.php\?assign=\d+$/);
  }
  assert.equal(items['Assignment #0'], undefined, 'closed work has no deadline');
});

test('greyed-out work has no link or progress on its row', () => {
  const grey = assignmentRows(html).find((row) => row[0].startsWith('Assignment #13'));
  assert.ok(grey);
  assert.equal(grey.href, '');
  assert.equal(grey.progress, null);
});

test('a relative link without a page address gives no url, and plain table rows are unchanged', () => {
  const withLink = assignmentRows(html).find((row) => row[0] === 'Assignment #8');
  assert.equal('url' in parseRows([withLink], { now: NOW })[0], false);
  const [item] = parseRows([['Assignment 4', 'Oct 30, 2026 11:59 PM']], { now: NOW });
  assert.deepEqual(Object.keys(item).sort(), ['dueAt', 'kind', 'source', 'title']);
});

test('pageUrl overrides source when resolving links', () => {
  const withLink = assignmentRows(html).find((row) => row[0] === 'Assignment #8');
  const [item] = parseRows([withLink], { now: NOW, source: 'not a url', pageUrl: PAGE });
  assert.match(item.url, /^https:\/\/www\.childsmath\.ca\//);
});

test('assignmentRows keeps its [name, rest] cells', () => {
  const row = assignmentRows(html).find((cells) => cells[0] === 'Assignment #8');
  assert.deepEqual([...row], ['Assignment #8', '(Due date: 11:59pm on Friday November 27)']);
});
