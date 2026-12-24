'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openBoard } = require('../src/board/store.cjs');
const { mergeDuplicates } = require('../src/board/dedupe.cjs');
const { findSameDeadline } = require('../src/board/match.cjs');
const { ingestAvenue } = require('../src/board/ingest.cjs');
const { similar } = require('../src/calendar.cjs');

const NOW = new Date('2026-10-20T12:00:00Z');
const board = () => { let n = 0; return openBoard(':memory:', { now: () => new Date(NOW.getTime() + n++), makeId: () => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` }); };
const add = (b, fields) => b.upsertFromSource({ kind: 'midterm', ...fields });

// The SOCPSY 1Z03 midterm that reached the board three times: twice from Brightspace's calendar (start and
// end of the exam) and once from Claude reading an announcement with a long title.
const socpsy = (b) => {
  add(b, { source: 'avenue', sourceKey: 'avenue:1:calendar-1', course: 'SOCPSY 1Z03', title: 'Midterm Exam', dueAt: '2026-10-21T15:30:00.000Z' });
  add(b, { source: 'avenue', sourceKey: 'avenue:1:calendar-2', course: 'SOCPSY 1Z03', title: 'Midterm Exam', dueAt: '2026-10-21T16:20:00.000Z' });
  add(b, { source: 'ai', sourceKey: 'ai:1:midterm', course: 'SOCPSY 1Z03', title: 'SOCPSY 1Z03 Midterm Exam (open book, write anywhere, 11:30-12:20)', dueAt: '2026-10-21T15:30:00.000Z' });
};

test('a long Claude title matches the short Brightspace one for the same exam', () => {
  assert.ok(similar('Midterm Exam', 'SOCPSY 1Z03 Midterm Exam (open book, write anywhere, 11:30-12:20)', ['SOCPSY 1Z03']));
  assert.ok(similar('Assignment', 'Assignment', []), 'identical one-word titles still match');
  assert.ok(!similar('Midterm Exam', 'Final Exam', []));
  assert.ok(!similar('Quiz 1', 'Quiz 2 review', []), 'different numbers never match');
});

test('three cards for one exam fold into one, and the survivor is the structured source', () => {
  const b = board();
  socpsy(b);
  assert.equal(mergeDuplicates(b).length, 2);
  const open = b.list().filter((card) => card.status !== 'archived');
  assert.equal(open.length, 1);
  assert.equal(open[0].source, 'avenue');
  assert.equal(mergeDuplicates(b).length, 0, 'merging twice changes nothing');
});

test('a finished copy does not finish the survivor', () => {
  const b = board();
  socpsy(b);
  const ai = b.list().find((card) => card.source === 'ai');
  b.markDone(ai.id);
  mergeDuplicates(b);
  assert.deepEqual(b.list().filter((card) => card.status === 'todo').map((card) => card.source), ['avenue']);
});

test('a card ticked off by mistake can be reopened', () => {
  const b = board();
  const card = add(b, { source: 'avenue', sourceKey: 'avenue:1:z', course: 'MATH 1ZC3', title: 'Assignment 3', dueAt: '2026-11-01T03:59:00.000Z' }).card;
  b.markDone(card.id);
  assert.equal(b.reopen(card.id).status, 'todo');
  assert.equal(b.get(card.id).doneAt, null);
});

test('the survivor takes over a calendar event the duplicate had', () => {
  const b = board();
  socpsy(b);
  const ai = b.list().find((card) => card.source === 'ai');
  b.setCalendarEvent(ai.id, 'event-1');
  mergeDuplicates(b);
  assert.equal(b.list().find((card) => card.status !== 'archived').calendarEventId, 'event-1');
});

test('different deadlines, other courses and other numbers stay separate', () => {
  const b = board();
  add(b, { source: 'avenue', sourceKey: 'a1', course: 'MATH 1ZC3', title: 'Assignment 3', kind: 'assignment', dueAt: '2026-10-31T03:59:00.000Z' });
  add(b, { source: 'avenue', sourceKey: 'a2', course: 'MATH 1ZC3', title: 'Assignment 4', kind: 'assignment', dueAt: '2026-10-31T03:59:00.000Z' });
  add(b, { source: 'avenue', sourceKey: 'a3', course: 'MATH 1ZA3', title: 'Assignment 3', kind: 'assignment', dueAt: '2026-10-31T03:59:00.000Z' });
  add(b, { source: 'avenue', sourceKey: 'a4', course: 'MATH 1ZC3', title: 'Assignment 3', kind: 'assignment', dueAt: '2026-11-20T03:59:00.000Z' });
  assert.equal(mergeDuplicates(b).length, 0);
});

test('a card typed without a course merges with the same deadline that has one', () => {
  const b = board();
  b.create({ title: 'Computing assignment 2', dueAt: '2026-11-02T04:59:00.000Z' });
  add(b, { source: 'avenue', sourceKey: 'a1', course: 'ENGINEER 1P13', title: 'Computing Assignment 2', kind: 'assignment', dueAt: '2026-11-02T04:59:00.000Z' });
  mergeDuplicates(b);
  assert.deepEqual(b.list().filter((card) => card.status !== 'archived').map((card) => card.course), ['ENGINEER 1P13']);
});

test('a deadline already ticked off is not added again by the next sync', () => {
  const b = board();
  add(b, { source: 'avenue', sourceKey: 'avenue:1:dropbox-1', course: 'ENGINEER 1P13', title: 'Graphics Lab 5', dueAt: '2026-10-22T03:59:00.000Z' });
  b.markDone(b.list()[0].id);
  assert.ok(findSameDeadline(b, { course: 'ENGINEER 1P13', title: 'Graphics Lab 5', dueAt: '2026-10-22T03:59:00.000Z' }));
  ingestAvenue(b, [{ id: 'calendar-9', orgUnitId: '1', course: 'ENGINEER 1P13', title: 'Graphics Lab 5', dueAt: '2026-10-22T03:59:00.000Z' }], NOW);
  assert.equal(b.list().length, 1);
});

test('the abbreviation and the full name are one deadline', () => {
  const b = board();
  b.create({ title: 'Assign. #3', course: 'MATH 1ZC3', dueAt: '2026-11-01T03:59:00.000Z' });
  ingestAvenue(b, [], NOW);
  add(b, { source: 'childsmath', sourceKey: 'cm1', course: 'MATH 1ZC3', title: 'Assignment #3', kind: 'assignment', dueAt: '2026-11-01T03:59:00.000Z' });
  mergeDuplicates(b);
  assert.equal(b.list().filter((card) => card.status !== 'archived').length, 1);
});

test('different items on the same day are never one deadline', () => {
  const different = [
    ['Lab 3 Prelab', 'Lab 3 Report'], ['Week 3 Quiz 1', 'Week 4 Quiz 1'], ['Assignment 3 Part 2', 'Assignment 5 Part 2'],
    ['Midterm 1 Part A', 'Midterm 1 Part B'], ['Lab 1A Report', 'Lab 1B Report'], ['Quiz 1 (Ch 1-3)', 'Quiz 2 (Ch 1-3)'],
    ['Assignment #3', 'Assignment #5'], ['Quiz 1', 'Quiz 10'],
  ];
  for (const [a, b] of different) assert.ok(!similar(a, b), `${a} / ${b}`);
});

test('the same item worded with extra detail still matches', () => {
  assert.ok(similar('Quiz 1', 'Quiz 1 (Ch 1-3)'));
  assert.ok(similar('Assignment 3', 'Assignment 3 due 11:59pm'));
  assert.ok(similar('Computing Assignment 2', 'Computing assignment 2'));
});

test('merging two cards that each have a calendar event reports the event left behind', () => {
  const b = board();
  const first = add(b, { source: 'avenue', sourceKey: 'avenue:1:a', course: 'MATH 1ZA3', title: 'Assignment 4', dueAt: '2026-10-25T03:59:00.000Z' }).card;
  const second = add(b, { source: 'ai', sourceKey: 'ai:1:a', course: 'MATH 1ZA3', title: 'Assignment 4', dueAt: '2026-10-25T03:59:00.000Z' }).card;
  b.setCalendarEvent(first.id, 'EV-KEEP');
  b.setCalendarEvent(second.id, 'EV-EXTRA');
  const merged = mergeDuplicates(b);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].orphanedEventId, 'EV-EXTRA');
  assert.equal(b.get(first.id).calendarEventId, 'EV-KEEP');
});

test('wording around the item does not split true duplicates', () => {
  const same = [
    ['Lab 3 Report', 'Submit a Lab 3 Report'], ['Complete a Quiz 1', 'Quiz 1'], ["Prof's Quiz 1", 'Quiz 1'],
    ['Midterm Exam 1', 'Midterm Exam (11:30-12:20)'], ['Assignment 2 (11:59pm)', 'Assignment 2 (due Oct 28)'],
    ['Chapter 1-3 Quiz 1', 'Quiz 1 Chapter 1-3'],
  ];
  for (const [a, b] of same) assert.ok(similar(a, b), `${a} / ${b}`);
});

test('separately scheduled occurrences of the same manual ticket survive reconciliation', () => {
  const b = board();
  for (const hour of ['10', '15']) b.createImported({ title: 'Practice', dueAt: '2026-10-21T' + hour + ':00' });
  assert.equal(mergeDuplicates(b).length, 0);
  assert.equal(b.list({ status: 'todo' }).length, 2);
  b.close();
});

test('manual tasks for different people at the same time both stay visible', () => {
  const b = board();
  for (const name of ['Alice', 'Bob']) b.createImported({ title: 'Email project report to ' + name, dueAt: '2026-10-21' });
  assert.equal(mergeDuplicates(b).length, 0);
  b.close();
});

test('merging duplicate tickets preserves distinct subtasks and checked steps', (t) => {
  const b = board();
  t.after(() => b.close());
  const fields = { title: 'Essay', course: 'SOCPSY 1Z03', dueAt: '2026-10-21T15:30:00.000Z' };
  const { card } = add(b, { ...fields, source: 'avenue', sourceKey: 'avenue:essay' });
  b.patch(card.id, { subtasks: [{ title: 'Draft' }] });
  b.create({ ...fields, subtasks: [{ title: 'Draft', done: true }, { title: 'Revise' }] });
  assert.equal(mergeDuplicates(b).length, 1);
  assert.deepEqual(b.get(card.id).subtasks, [{ title: 'Draft', done: true }, { title: 'Revise', done: false }]);
});
