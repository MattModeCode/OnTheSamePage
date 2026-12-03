'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { tidyTitle } = require('../src/board/titles.cjs');

test('lower and upper case titles get the same capitalisation', () => {
  assert.equal(tidyTitle('assignment 6'), 'Assignment 6');
  assert.equal(tidyTitle('ASSIGNMENT 6'), 'Assignment 6');
  assert.equal(tidyTitle('review of the limits'), 'Review of the Limits');
});

test('a title already written with care is left alone apart from the first letter', () => {
  assert.equal(tidyTitle('Lab 3: Kinematics'), 'Lab 3: Kinematics');
  assert.equal(tidyTitle('pH Quiz'), 'PH Quiz');
});

test('short all-caps words stay as acronyms', () => {
  assert.equal(tidyTitle('HW 3 DUE'), 'HW 3 Due');
});

test('midterm spellings agree', () => {
  assert.equal(tidyTitle('mid-term 1'), 'Midterm 1');
  assert.equal(tidyTitle('Mid term 2'), 'Midterm 2');
});

test('number marks and leading zeros go, times and dates keep theirs', () => {
  assert.equal(tidyTitle('Lab #3'), 'Lab 3');
  assert.equal(tidyTitle('Assignment No. 4'), 'Assignment 4');
  assert.equal(tidyTitle('Assignment 06'), 'Assignment 6');
  assert.equal(tidyTitle('Quiz 2026-10-05 at 09:30'), 'Quiz 2026-10-05 at 09:30');
  assert.equal(tidyTitle('No. 5'), 'No. 5');
});

test('codes, times and ordinary words are not changed', () => {
  assert.equal(tidyTitle('PHYSICS 1D03 Lab #3'), 'PHYSICS 1D03 Lab 3');
  assert.equal(tidyTitle('Tutorial Section C02'), 'Tutorial Section C02');
  assert.equal(tidyTitle('Due 0800'), 'Due 0800');
  assert.equal(tidyTitle('HW 3 - Q1 to Q05'), 'HW 3 - Q1 to Q05');
  assert.equal(tidyTitle('Prime Number 7 Problems'), 'Prime Number 7 Problems');
  assert.equal(tidyTitle('Quiz 10:05 start'), 'Quiz 10:05 start');
});

test('spacing and trailing punctuation are cleaned', () => {
  assert.equal(tidyTitle('  assignment   6 : '), 'Assignment 6');
});

test('it is idempotent, so a second pass changes nothing', () => {
  for (const raw of ['assignment 6', 'HW 3 DUE', 'mid-term 1', 'Lab #03', 'Review of the Limits']) {
    const once = tidyTitle(raw);
    assert.equal(tidyTitle(once), once, raw);
  }
});

test('empty input gives an empty title', () => {
  assert.equal(tidyTitle(''), '');
  assert.equal(tidyTitle(undefined), '');
});
