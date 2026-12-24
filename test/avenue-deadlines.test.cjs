'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { runAvenueSync, runAvenueDeadlines } = require('../src/sync/avenue/sync.cjs');
const { openBoard } = require('../src/board/store.cjs');
const { ingestAvenue } = require('../src/board/ingest.cjs');
const { validateSettings, DEFAULTS } = require('../src/config.cjs');
const { createScheduler } = require('../src/sync/scheduler.cjs');

const FIXTURES = path.join(__dirname, 'fixtures', 'avenue');
const fixture = (name) => fs.readFile(path.join(FIXTURES, name), 'utf8');
const json = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'application/json' } });
const config = { courses: [{ folder: 'ENGINEER 1P13', avenueMatch: ['ENGINEER 1P13'] }] };
const ORIGIN = 'https://avenue.cllmcmaster.ca';
const NOW = new Date('2026-09-22T12:00:00Z');

const QUIZZES = JSON.stringify({ Objects: [{ QuizId: 77, Name: 'Quiz 1', DueDate: '2026-09-30T03:59:00.000Z' }] });
const EVENTS = JSON.stringify([{ CalendarEventId: 88, Title: 'Midterm exam', StartDateTime: '2026-10-20T14:00:00.000Z' }]);

// Records every URL it is asked for. Anything that is not a deadline route would be content or a download.
function fakeAvenue({ submissions, userId = '100001' }) {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    const { pathname } = new URL(url);
    if (pathname.endsWith('/users/whoami')) return json(JSON.stringify({ Identifier: userId }));
    if (pathname.includes('/enrollments/myenrollments')) return json(await fixture('enrollments.json'));
    if (pathname.endsWith('/786490/dropbox/folders/')) return json(await fixture('dropbox-folders.json'));
    if (pathname.endsWith('/dropbox/folders/359843/submissions/')) return json(submissions);
    if (pathname.endsWith('/786490/quizzes/')) return json(QUIZZES);
    if (pathname.includes('/786490/calendar/events/')) return json(EVENTS);
    return json('[]', 404);
  };
  return { fetchFn, urls };
}

const byId = (deadlines, id) => deadlines.find((deadline) => deadline.id === id);

test('light pass carries the latest submission date and a page url on every deadline', async () => {
  const entry = JSON.parse(await fixture('dropbox-submissions.json'));
  entry[0].Submissions.push({ ...entry[0].Submissions[0], Id: 2, SubmissionDate: '2026-09-15T10:00:00.000Z' });
  const { fetchFn } = fakeAvenue({ submissions: JSON.stringify(entry) });
  const result = await runAvenueDeadlines({ fetchFn, config });
  const dropbox = byId(result.deadlines, 'dropbox-359843');
  assert.equal(dropbox.submittedAt, '2026-09-15T10:00:00.000Z');
  assert.equal(dropbox.url, `${ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=786490&db=359843`);
  assert.equal(byId(result.deadlines, 'quiz-77').url, `${ORIGIN}/d2l/lms/quizzing/user/quiz_summary.d2l?ou=786490&qi=77`);
  assert.equal(byId(result.deadlines, 'calendar-88').url, `${ORIGIN}/d2l/le/calendar/786490/event/88/detailsview`);
  assert.equal(byId(result.deadlines, 'quiz-77').submittedAt, undefined);
});

test('a folder with no submissions has no submittedAt', async () => {
  const { fetchFn } = fakeAvenue({ submissions: JSON.stringify([{ Entity: { EntityId: 1 }, Feedback: null, Submissions: [] }]) });
  const { deadlines } = await runAvenueDeadlines({ fetchFn, config });
  assert.equal(byId(deadlines, 'dropbox-359843').submittedAt, undefined);
});

test('a submission with no readable date still counts, with the same stable stamp every pass', async () => {
  const entry = JSON.parse(await fixture('dropbox-submissions.json'));
  delete entry[0].Submissions[0].SubmissionDate;
  const { fetchFn } = fakeAvenue({ submissions: JSON.stringify(entry) });
  const { deadlines } = await runAvenueDeadlines({ fetchFn, config });
  const first = byId(deadlines, 'dropbox-359843').submittedAt;
  assert.ok(Number.isFinite(Date.parse(first)));
  const again = await runAvenueDeadlines({ fetchFn, config });
  assert.equal(byId(again.deadlines, 'dropbox-359843').submittedAt, first);
});

test('light pass asks only for enrolments, folders, submissions, quizzes and the calendar', async () => {
  const { fetchFn, urls } = fakeAvenue({ submissions: await fixture('dropbox-submissions.json') });
  await runAvenueDeadlines({ fetchFn, config });
  assert.ok(urls.length > 0);
  for (const url of urls) {
    const { pathname } = new URL(url);
    assert.ok(/enrollments|\/dropbox\/folders\/(\d+\/submissions\/)?$|\/quizzes\/|\/calendar\//.test(pathname), `unexpected request ${pathname}`);
    assert.ok(!/content|news|discussion|attachments|\/files\//.test(pathname), `content request ${pathname}`);
  }
});

test('the full crawl also reports submittedAt and url on its deadlines', async () => {
  const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'ots-dl-'));
  const { fetchFn } = fakeAvenue({ submissions: await fixture('dropbox-submissions.json') });
  const result = await runAvenueSync({ config, root: path.join(dir, 'root'), manifestFile: path.join(dir, 'm.json'), fetchFn, sleep: async () => {} });
  const dropbox = byId(result.deadlines, 'dropbox-359843');
  assert.equal(dropbox.submittedAt, '2026-09-14T20:32:26.397Z');
  assert.ok(dropbox.url.startsWith(`${ORIGIN}/d2l/lms/dropbox/`));
});

test('a submitted dropbox reaches the board with its link and finishes the card', async () => {
  const { fetchFn } = fakeAvenue({ submissions: await fixture('dropbox-submissions.json') });
  const { deadlines } = await runAvenueDeadlines({ fetchFn, config });
  const board = openBoard(':memory:', { now: () => NOW, deviceId: '11111111-1111-4111-8111-111111111111' });
  ingestAvenue(board, deadlines, NOW);
  const card = board.list().find((item) => item.sourceKey === 'avenue:786490:dropbox-359843');
  assert.equal(card.url, `${ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=786490&db=359843`);
  assert.equal(card.submittedAt, '2026-09-14T20:32:26.397Z');
  assert.equal(board.list().find((item) => item.sourceKey.endsWith('quiz-77')).status, 'todo');
  assert.equal(board.get(card.id).status, 'done');
  assert.equal(board.get(card.id).doneBy, 'auto');
});

test('Brightspace feedback and absent submissions leave the card checked until the site explicitly resets it', async () => {
  const [submitted] = JSON.parse(await fixture('dropbox-submissions.json'));
  const board = openBoard(':memory:', { now: () => NOW });
  const sync = async (entries, userId) => {
    const { fetchFn } = fakeAvenue({ submissions: JSON.stringify(entries), userId });
    const { deadlines } = await runAvenueDeadlines({ fetchFn, config });
    return ingestAvenue(board, deadlines, NOW).filter(({ automatic }) => automatic);
  };
  const [finished] = await sync([submitted]);
  const id = finished.card.id;
  const Feedback = { IsGraded: true, Feedback: { Text: 'Please revise if you wish.' } };
  assert.deepEqual(await sync([{ ...submitted, Status: 3, Feedback }]), []);
  assert.deepEqual(await sync([]), []);
  assert.deepEqual(await sync([{ ...submitted, Status: 0, Submissions: [] }]), []);
  assert.equal(board.get(id).status, 'done');

  const unsubmitted = { ...submitted, Status: 0, Submissions: [], CompletionDate: null };
  assert.deepEqual(await sync([unsubmitted], 'a-different-user'), []);
  assert.equal(board.get(id).status, 'done');
  const [reopened] = await sync([unsubmitted]);
  assert.deepEqual([reopened.card.id, reopened.card.status, reopened.change], [id, 'todo', 'reopened']);
  assert.deepEqual(await sync([unsubmitted]), []);

  board.markDone(id);
  assert.deepEqual(await sync([submitted]), []);
  assert.deepEqual(await sync([unsubmitted]), []);
  assert.equal(board.get(id).doneBy, 'user');
});

test('the deadline check interval defaults to 15 and accepts 5 to 240', () => {
  assert.equal(DEFAULTS.intervals.avenueDeadlines, 15);
  assert.equal(validateSettings({}).intervals.avenueDeadlines, 15);
  assert.equal(validateSettings({ intervals: { avenueDeadlines: 5 } }).intervals.avenueDeadlines, 5);
  assert.equal(validateSettings({ intervals: { avenueDeadlines: 240 } }).intervals.avenueDeadlines, 240);
  assert.throws(() => validateSettings({ intervals: { avenueDeadlines: 4 } }), /Deadline check interval/);
  assert.throws(() => validateSettings({ intervals: { avenueDeadlines: 241 } }), /Deadline check interval/);
});

test('the scheduler runs the deadline job on its own 15 minute interval, beside the full job', async () => {
  let clock = 0;
  const runs = [];
  const minutes = { avenue: 120, avenueDeadlines: 15 };
  const jobs = Object.keys(minutes).map((id) => ({ id, enabled: () => true, intervalMinutes: () => minutes[id], run: async () => { runs.push(`${id}@${clock}`); } }));
  const scheduler = createScheduler({ jobs, now: () => clock * 60000 });
  await scheduler.tick();
  clock = 15;
  await scheduler.tick();
  clock = 30;
  await scheduler.tick();
  assert.deepEqual(runs, ['avenue@0', 'avenueDeadlines@0', 'avenueDeadlines@15', 'avenueDeadlines@30']);
});

test('with no course list and no selection, every active enrolment is in scope', async () => {
  const { fetchFn } = fakeAvenue({ submissions: await fixture('dropbox-submissions.json') });
  const result = await runAvenueDeadlines({ fetchFn, config: { courses: [] } });
  assert.ok(result.courses >= 1);
  assert.ok(byId(result.deadlines, 'quiz-77'));
});
