'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractTickets, MAX_TEXT } = require('../src/ai/providers.cjs');
const { MAX_TICKETS } = require('../src/ai/ticket.cjs');

function instant(text, courses = []) {
  const now = new Date(2026, 11, 8, 14, 0); // Tuesday, local time
  const unexpected = () => assert.fail('Instant extraction should never contact a model');
  return extractTickets({ provider: 'instant', text, now, courses, fetch: unexpected, spawnFn: unexpected, claude: unexpected, codex: unexpected });
}

test('a single undated errand needs no model, course or date', async () => {
  assert.deepEqual(await instant('  Pick up bread and milk  '), [
    { title: 'Pick up bread and milk', sourceText: 'Pick up bread and milk', course: '', kind: 'other', dueAt: null },
  ]);
});

test('instant preview preserves the order of mixed lists and ignores blank lines', async () => {
  const tasks = await instant('- Call home\n• Renew pass\n\n1. Print notes\n2) Buy pens; Return books');
  assert.deepEqual(tasks.map(({ title }) => title), ['Call home', 'Renew pass', 'Print notes', 'Buy pens', 'Return books']);
});

test('two events in a sentence keep separate courses, kinds and times', async () => {
  const tasks = await instant('math 1za3 quiz tomorrow at 5pm and physics lab Friday at noon', ['MATH 1ZA3', 'PHYSICS 1D03']);
  assert.equal(tasks.length, 2);
  assert.match(tasks[0].title, /quiz/i);
  assert.match(tasks[1].title, /lab/i);
  assert.deepEqual(tasks.map(({ course, kind, dueAt }) => [course, kind, dueAt]), [
    ['MATH 1ZA3', 'quiz', new Date(2026, 11, 9, 17).toISOString()],
    ['PHYSICS 1D03', 'lab', new Date(2026, 11, 11, 12).toISOString()],
  ]);
});

test('instant dates use local day end, explicit times and the next occurrence of a month', async () => {
  const tasks = await instant('Essay 2026-12-20\nAppointment 2026-12-21T16:30\nExam January 5 at 9am');
  assert.deepEqual(tasks.map(({ dueAt }) => dueAt), [
    new Date(2026, 11, 20, 23, 59).toISOString(),
    new Date(2026, 11, 21, 16, 30).toISOString(),
    new Date(2027, 0, 5, 9).toISOString(),
  ]);
});

test('an impossible date neither loses the task nor rolls it into March', async () => {
  const tasks = await instant('Dentist 2027-02-30');
  assert.equal(tasks.length, 1);
  assert.match(tasks[0].title, /Dentist/i);
  assert.equal(tasks[0].dueAt, null);
});

test('instant preview enforces text and ticket limits without silently dropping tasks', async () => {
  await assert.rejects(instant('  \n  '), /at least one/);
  await assert.rejects(instant('x'.repeat(MAX_TEXT + 1)), /at most/);
  const lines = Array.from({ length: MAX_TICKETS }, (_, i) => 'Task ' + (i + 1)).join('\n');
  assert.equal((await instant(lines)).length, MAX_TICKETS);
  await assert.rejects(instant(lines + '\nOne more'), /at most 50/);
});

test('commas separate events but keep an explicit year with its date', async () => {
  const tasks = await instant('Essay on Monday, lab Wednesday, quiz Friday; Dentist Jan 5, 2027 at 3pm');
  assert.deepEqual(tasks.map(({ title }) => title), ['Essay', 'lab', 'quiz', 'Dentist']);
  assert.equal(tasks[3].dueAt, new Date(2027, 0, 5, 15).toISOString());
});

test('numbered events, dotted times and deadlines with by keep the right clock', async () => {
  const tasks = await instant('Practice session 10 tomorrow at 4pm\nMeet Friday at 3 p.m. in room B\nQuiz 11 due on Wednesday by 11:59pm');
  assert.deepEqual(tasks.map(({ title }) => title), ['Practice session 10', 'Meet in room B', 'Quiz 11']);
  assert.deepEqual(tasks.map(({ dueAt }) => dueAt), [
    new Date(2026, 11, 9, 16).toISOString(), new Date(2026, 11, 11, 15).toISOString(), new Date(2026, 11, 9, 23, 59).toISOString(),
  ]);
});

test('midnight tonight is the upcoming midnight, never noon', async () => {
  const [ticket] = await instant('Submit tonight at midnight');
  assert.equal(ticket.dueAt, new Date(2026, 11, 9).toISOString());
});

test('Describe it groups indented steps under their ticket and keeps top-level bullets separate', async () => {
  const tickets = await instant('- Essay Friday\n  - [x] Read and review notes\n  - Draft\n- Lab tomorrow\nsubtask: Print data');
  assert.deepEqual(tickets.map(({ title }) => title), ['Essay', 'Lab']);
  assert.deepEqual(tickets[0].subtasks, [{ title: 'Read and review notes', done: true }, { title: 'Draft', done: false }]);
  assert.deepEqual(tickets[1].subtasks, [{ title: 'Print data', done: false }]);
  assert.equal(tickets[0].dueAt, new Date(2026, 11, 11, 23, 59).toISOString());
});

test('inline subtasks keep a single parent, and an orphaned step reports an error', async () => {
  const [task] = await instant('Presentation tomorrow with subtasks: Plan, Rehearse');
  assert.deepEqual(task.subtasks.map(({ title }) => title), ['Plan', 'Rehearse']);
  await assert.rejects(instant('subtask: Plan'), /ticket/i);
});

test('a compound heading stays one parent when it introduces subtasks', async () => {
  const title = 'Read and review paper';
  for (const suffix of ['\n  - Annotate\n  - Summarize', ' with subtasks: Annotate, Summarize']) {
    const tasks = await instant(title + suffix);
    assert.deepEqual(tasks.map((task) => task.title), [title]);
    assert.deepEqual(tasks[0].subtasks.map((step) => step.title), ['Annotate', 'Summarize']);
  }
});
