'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { sanitizeSegment } = require('../src/sync/avenue/core.cjs');
const { fitRelative, shortenName } = require('../src/sync/path-fit.cjs');

test('Windows device names are caught with any extension, in any case', () => {
  assert.equal(sanitizeSegment('con.txt'), '_con.txt');
  assert.equal(sanitizeSegment('NUL.pdf'), '_NUL.pdf');
  assert.equal(sanitizeSegment('lpt1.mp4'), '_lpt1.mp4');
  assert.equal(sanitizeSegment('Com9.docx'), '_Com9.docx');
  assert.equal(sanitizeSegment('AUX'), '_AUX');
  assert.equal(sanitizeSegment('prn'), '_prn');
});

test('a device name is caught before the first dot, not just the last', () => {
  assert.equal(sanitizeSegment('con.tar.gz'), '_con.tar.gz');
  assert.equal(sanitizeSegment('nul.backup.pdf'), '_nul.backup.pdf');
  assert.equal(sanitizeSegment('con .txt'), '_con.txt', 'the space before the dot goes too');
  assert.equal(sanitizeSegment('COM\u00b9.txt'), '_COM\u00b9.txt');
});

test('names that only look like device names are left alone', () => {
  assert.equal(sanitizeSegment('console.txt'), 'console.txt');
  assert.equal(sanitizeSegment('com10.txt'), 'com10.txt');
  assert.equal(sanitizeSegment('lecture.con.txt'), 'lecture.con.txt');
  assert.equal(sanitizeSegment('Lab 1.pdf'), 'Lab 1.pdf');
});

const ROOT = 'C:\\Users\\Sam\\Documents\\McMaster\\First Year';
const fullLength = (root, parts) => [root, ...parts].join('\\').length;

test('a path that fits is returned as it is, and other systems are never changed', () => {
  const parts = ['PHYSICS 1D03', 'Week 1', 'Notes.pdf'];
  assert.deepEqual(fitRelative(ROOT, parts, { platform: 'win32' }), parts);
  const long = ['x'.repeat(300), 'y'.repeat(300)];
  assert.deepEqual(fitRelative('/Users/sam', long, { platform: 'darwin' }), long);
});

test('on Windows a long file name is shortened first, keeping its extension', () => {
  const name = `${'Lecture notes on thermodynamics '.repeat(8)}final.pdf`;
  const parts = ['PHYSICS 1D03', 'Week 1', name];
  const fitted = fitRelative(ROOT, parts, { platform: 'win32' });
  assert.ok(fullLength(ROOT, fitted) <= 240, `path is ${fullLength(ROOT, fitted)} characters`);
  assert.ok(fitted[2].endsWith('.pdf'));
  assert.deepEqual(fitted.slice(0, 2), parts.slice(0, 2), 'folders are kept while the file name can absorb it');
  assert.deepEqual(fitRelative(ROOT, parts, { platform: 'win32' }), fitted, 'the same name always shortens the same way');
});

test('two long names that begin alike stay different after shortening', () => {
  const base = 'a'.repeat(200);
  const [one, two] = [`${base}1.pdf`, `${base}2.pdf`].map((name) => fitRelative(ROOT, ['C', name], { platform: 'win32' })[1]);
  assert.notEqual(one, two);
});

test('when the file name is already short, long folder names shorten next', () => {
  const folder = 'Module with a very long descriptive title '.repeat(4).trim();
  const parts = ['PHYSICS 1D03', folder, folder, folder, 'Notes on waves and optics for the midterm.pdf'];
  const fitted = fitRelative(ROOT, parts, { platform: 'win32' });
  assert.ok(fullLength(ROOT, fitted) <= 240, `path is ${fullLength(ROOT, fitted)} characters`);
  assert.ok(fitted[4].endsWith('.pdf'));
  assert.ok(fitted.every((part) => part.length > 0));
});

test('a root too long for any shortening is refused with a way out', () => {
  const root = `C:\\${'r'.repeat(230)}`;
  assert.throws(() => fitRelative(root, ['PHYSICS 1D03', 'Week 1', 'Notes.pdf'], { platform: 'win32' }), /Choose a shorter course folder/);
});

test('shortening never splits a surrogate pair or leaves a trailing dot', () => {
  const short = shortenName(`${'a'.repeat(10)}\u{1F600}${'b'.repeat(20)}`, 18);
  assert.ok(!/[\uD800-\uDBFF]~/.test(short));
  assert.ok(short.length <= 18);
  assert.ok(!/\.~/.test(shortenName(`${'a'.repeat(11)}.${'b'.repeat(30)}`, 18)));
});

