'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runAvenueSync, matchCourse } = require('../src/sync/avenue/sync.cjs');

const FIXTURES = path.join(__dirname, 'fixtures', 'avenue');
const fixture = async (name) => fs.readFile(path.join(FIXTURES, name), 'utf8');
const json = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'application/json' } });
const notFound = () => new Response('', { status: 404 });

// Replays the recorded Brightspace responses; any other URL is treated as a file download.
function fakeAvenue({ downloads }) {
  return async (url) => {
    const { pathname } = new URL(url);
    if (pathname.includes('/enrollments/myenrollments')) return json(await fixture('enrollments.json'));
    if (pathname.endsWith('/786490/content/root/')) return json(await fixture('content-root.json'));
    if (pathname.endsWith('/786490/content/modules/5673160/structure/')) return json(await fixture('module-structure-root.json'));
    if (pathname.endsWith('/786490/content/modules/5673167/structure/')) return json(await fixture('module-structure.json'));
    if (pathname.includes('/content/modules/')) return json('[]');
    if (pathname.endsWith('/786490/news/')) return json(await fixture('news.json'));
    if (pathname.endsWith('/786490/dropbox/folders/')) return json(await fixture('dropbox-folders.json'));
    if (pathname.includes('/api/') && !pathname.includes('/attachments/')) return notFound();
    downloads.push(pathname);
    return new Response(Buffer.from('file-bytes'), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
  };
}

const config = { courses: [{ folder: 'ENGINEER 1P13', avenueMatch: ['ENGINEER 1P13'] }] };

async function listFiles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
}

async function setup() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ots-avenue-'));
  const root = path.join(directory, 'First Year');
  return { root, manifestFile: path.join(directory, 'avenue-manifest.json') };
}

test('matches enrolments to configured courses only', () => {
  assert.equal(matchCourse({ code: 'ENGINEER 1P13A', name: 'Integrated Cornerstone' }, config).folder, 'ENGINEER 1P13');
  assert.equal(matchCourse({ code: 'SOCPSY 1Z03', name: 'Social Psychology' }, config), null);
});

test('downloads a configured course into its folder and skips the others', async () => {
  const paths = await setup();
  const downloads = [];
  const result = await runAvenueSync({ ...paths, config, fetchFn: fakeAvenue({ downloads }), sleep: async () => {} });
  assert.equal(result.courses, 1);
  assert.equal(result.failed, 0);
  assert.ok(result.downloaded > 0);
  const files = await listFiles(paths.root);
  assert.ok(files.length > 0);
  assert.ok(files.every((file) => file.startsWith(path.join(paths.root, 'ENGINEER 1P13'))), 'every file lands in the course folder');
  assert.ok(files.some((file) => file.endsWith('1 - 1P13 Course Outline (2026-27).docx')));
});

test('a second run downloads nothing', async () => {
  const paths = await setup();
  const first = [];
  await runAvenueSync({ ...paths, config, fetchFn: fakeAvenue({ downloads: first }), sleep: async () => {} });
  const second = [];
  const result = await runAvenueSync({ ...paths, config, fetchFn: fakeAvenue({ downloads: second }), sleep: async () => {} });
  assert.equal(result.downloaded, 0);
  assert.equal(second.length, 0);
  assert.ok(result.unchanged > 0);
});

test('a file already on disk is adopted and never overwritten', async () => {
  const paths = await setup();
  const probe = [];
  await runAvenueSync({ ...paths, config, fetchFn: fakeAvenue({ downloads: probe }), sleep: async () => {} });
  const [existing] = (await listFiles(paths.root)).filter((file) => file.endsWith('.docx'));
  await fs.writeFile(existing, 'my own copy');
  await fs.rm(paths.manifestFile);

  const downloads = [];
  const result = await runAvenueSync({ ...paths, config, fetchFn: fakeAvenue({ downloads }), sleep: async () => {} });
  assert.ok(result.adopted > 0);
  assert.equal(await fs.readFile(existing, 'utf8'), 'my own copy');
});

test('a failed download is reported and retried on the next run', async () => {
  const paths = await setup();
  let broken = true;
  const healthy = fakeAvenue({ downloads: [] });
  const fetchFn = async (url) => (broken && (!new URL(url).pathname.includes('/api/') || new URL(url).pathname.includes('/attachments/')) ? new Response('', { status: 500 }) : healthy(url));
  const failedRun = await runAvenueSync({ ...paths, config, fetchFn, sleep: async () => {} });
  assert.ok(failedRun.failed > 0);
  broken = false;
  const retry = await runAvenueSync({ ...paths, config, fetchFn, sleep: async () => {} });
  assert.equal(retry.failed, 0);
  assert.ok(retry.downloaded >= failedRun.failed);
});

test('an expired session surfaces as an error, not an empty course', async () => {
  const paths = await setup();
  const loginPage = async () => new Response('<html>Sign in</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  await assert.rejects(runAvenueSync({ ...paths, config, fetchFn: loginPage, sleep: async () => {} }), /session may have expired/);
});

test('a session that ends mid-download stops the run, keeps what was saved, and counts nothing as failed', async () => {
  const { SessionExpired } = require('../src/session/expired.cjs');
  const paths = await setup();
  const downloads = [];
  const healthy = fakeAvenue({ downloads });
  let served = 0;
  // The first file downloads; after that every request lands on the sign-in page.
  const fetchFn = async (url) => {
    const { pathname } = new URL(url);
    const isFile = !pathname.includes('/api/') || pathname.includes('/attachments/');
    if (isFile && served++ >= 1) throw new SessionExpired('Brightspace');
    return healthy(url);
  };
  await assert.rejects(runAvenueSync({ ...paths, config, fetchFn, sleep: async () => {} }), (error) => error.expired === true);
  const manifest = JSON.parse(await fs.readFile(paths.manifestFile, 'utf8'));
  const entries = Object.values(manifest.entries);
  assert.ok(entries.some((entry) => entry.status === 'ok'), 'the finished download is recorded');
  assert.ok(entries.every((entry) => entry.status !== 'failed'), 'an expiry is not a failed file');
});

test('adopts a copy avenue-harvest saved in its original flat layout', async () => {
  const paths = await setup();
  const legacyDir = path.join(paths.root, '_media', 'Avenue', 'ENGINEER 1P13A - Integrated Cornerstone Design Projects in Engineering');
  const probe = [];
  const logs = [];
  await runAvenueSync({ ...paths, config, fetchFn: fakeAvenue({ downloads: probe }), sleep: async () => {} });
  const [routed] = (await listFiles(paths.root)).filter((file) => file.endsWith('.docx'));
  const modules = path.relative(path.join(paths.root, 'ENGINEER 1P13'), path.dirname(routed)).split(path.sep).slice(1);
  await fs.rm(path.join(paths.root, 'ENGINEER 1P13'), { recursive: true });
  await fs.rm(paths.manifestFile);
  const legacyFile = path.join(legacyDir, ...modules, path.basename(routed));
  await fs.mkdir(path.dirname(legacyFile), { recursive: true });
  await fs.writeFile(legacyFile, 'old copy');

  const result = await runAvenueSync({ ...paths, config, fetchFn: fakeAvenue({ downloads: [] }), sleep: async () => {}, log: (message) => logs.push(message) });
  assert.ok(result.adopted >= 1, 'the old copy is adopted');
  assert.equal(await fs.readFile(legacyFile, 'utf8'), 'old copy');
  assert.equal((await listFiles(paths.root)).filter((file) => file.endsWith('.docx')).length, 1, 'no second copy is written');
});

test('names configured courses with no enrolment and enrolments left out', async () => {
  const paths = await setup();
  const logs = [];
  const wide = { courses: [...config.courses, { folder: 'The Engineering Career', avenueMatch: ['Engineering Career'] }] };
  await runAvenueSync({ ...paths, config: wide, fetchFn: fakeAvenue({ downloads: [] }), sleep: async () => {}, log: (message) => logs.push(message) });
  assert.ok(logs.some((line) => line.includes('no enrolment matched "The Engineering Career"')));
  assert.ok(logs.some((line) => line.includes('not syncing') && line.includes('SOCPSY 1Z03')));
});

test('assignment folders with a due date come back as deadlines for the course', async () => {
  const paths = await setup();
  const result = await runAvenueSync({ ...paths, config, fetchFn: fakeAvenue({ downloads: [] }), sleep: async () => {} });
  const lab = result.deadlines.find((deadline) => deadline.title === 'Graphics Lab 2');
  assert.ok(lab, 'the recorded dropbox folder is reported');
  assert.equal(lab.dueAt, '2026-09-23T21:30:00.000Z');
  assert.equal(lab.course, 'ENGINEER 1P13');
});

test('quiz and course-calendar dates become deadlines, and a refused route is skipped quietly', async () => {
  const paths = await setup();
  const base = fakeAvenue({ downloads: [] });
  const quizzes = { Objects: [{ QuizId: 7, Name: 'Quiz 2', DueDate: '2026-11-03T23:59:00.000Z' }, { QuizId: 8, Name: 'Practice', DueDate: null }] };
  const events = [
    { CalendarEventId: 1, Title: 'Midterm 1', StartDateTime: '2026-11-10T23:00:00.000Z' },
    { CalendarEventId: 2, Title: 'Lecture 12', StartDateTime: '2026-11-10T15:00:00.000Z' },
  ];
  const withRoutes = (refuse) => async (url) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/quizzes/')) return refuse ? new Response('', { status: 400 }) : json(JSON.stringify(quizzes));
    if (pathname.endsWith('/calendar/events/myEvents/')) return refuse ? new Response('', { status: 400 }) : json(JSON.stringify(events));
    return base(url);
  };
  const found = await runAvenueSync({ ...paths, config, fetchFn: withRoutes(false), sleep: async () => {} });
  const titles = found.deadlines.map((deadline) => deadline.title);
  assert.ok(titles.includes('Quiz 2') && titles.includes('Midterm 1'));
  assert.ok(!titles.includes('Practice') && !titles.includes('Lecture 12'), 'undated quizzes and lectures are ignored');
  const refused = await runAvenueSync({ ...paths, config, fetchFn: withRoutes(true), sleep: async () => {} });
  assert.ok(refused.deadlines.some((deadline) => deadline.title === 'Graphics Lab 2'), 'the rest of the crawl still works');
});

test('on Windows a deep course folder shortens the saved paths to stay under the limit', async () => {
  const baseline = await setup();
  await runAvenueSync({ ...baseline, config, fetchFn: fakeAvenue({ downloads: [] }), sleep: async () => {} });
  const plain = await listFiles(baseline.root);
  const deepest = Math.max(...plain.map((file) => file.length - baseline.root.length));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ots-avenue-'));
  const deep = path.join(directory, 'p'.repeat(Math.max(1, 255 - deepest - directory.length - 1)));
  assert.ok(deep.length + deepest > 240, 'the fixture is long enough to need shortening');
  const result = await runAvenueSync({ root: deep, manifestFile: path.join(directory, 'm.json'), config, fetchFn: fakeAvenue({ downloads: [] }), sleep: async () => {}, platform: 'win32' });
  const files = await listFiles(deep);
  assert.equal(result.failed, 0);
  assert.equal(files.length, plain.length, 'every file still lands');
  assert.ok(files.every((file) => file.length <= 250), `longest is ${Math.max(...files.map((file) => file.length))} characters`);
});

test('with downloads off nothing is written, but deadlines and announcement texts still come back', async () => {
  const paths = await setup();
  const downloads = [];
  const fetched = [];
  const fetcher = fakeAvenue({ downloads });
  await fs.writeFile(paths.manifestFile, 'old ledger');
  const result = await runAvenueSync({ ...paths, config, downloads: false, fetchFn: (url) => {
    fetched.push(new URL(url).pathname);
    return fetcher(url);
  } });
  assert.equal(result.downloaded, 0);
  assert.equal(downloads.length, 0, 'no file was requested');
  assert.deepEqual(await listFiles(paths.root).catch(() => []), []);
  assert.ok(result.deadlines.length > 0, 'deadlines still read');
  assert.ok(result.texts.length > 0, 'announcement texts still read');
  assert.ok(result.texts.every((text) => text.url.startsWith('https://avenue.cllmcmaster.ca/d2l/le/news/')));
  assert.ok(result.texts.every((item) => item.course === 'ENGINEER 1P13' && item.html && item.key.startsWith('avenue:')));
  assert.ok(fetched.every((route) => !/content|discussion/.test(route)), 'the download catalogue was skipped');
  assert.equal(await fs.readFile(paths.manifestFile, 'utf8'), 'old ledger', 'the disabled downloader leaves its ledger alone');
  await fs.rm(paths.manifestFile);
  // Turning downloads on afterwards still fetches everything.
  const later = [];
  const next = await runAvenueSync({ ...paths, config, fetchFn: fakeAvenue({ downloads: later }), sleep: async () => {} });
  assert.ok(next.downloaded > 0);
});
