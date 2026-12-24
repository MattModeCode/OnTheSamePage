'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const core = require('./core.cjs');
const { SITES } = require('../../sites.cjs');
const { fitRelative } = require('../path-fit.cjs');

// Read on each pass, because the school can change while the app runs.
const origin = () => new URL(SITES.avenue.home).origin;

const DOWNLOAD_ATTEMPTS = 3;
const RETRY_BASE_MS = 800;
const HTML_OK = /\.html?$/i;
// Where avenue-harvest's first generation put files: ~/Downloads/Avenue, a link into this folder.
const LEGACY_ROOT = '_media/Avenue';

// Windows only: a long course path shortens the file's name, then its folders. Other systems keep the planned path.
const fitPlanned = (root, relative, platform) => fitRelative(root, relative.split('/'), { platform }).join('/');

const normalise = (value) => String(value).toUpperCase().replace(/[^A-Z0-9]/g, '');

// The configured course a D2L enrolment belongs to, or null when it is not one of ours.
function matchCourse(course, config) {
  const haystack = normalise(`${course.code} ${course.name}`);
  return config.courses.find((entry) => entry.avenueMatch.some((needle) => haystack.includes(normalise(needle)))) || null;
}

const exists = (file) => fsp.access(file).then(() => true, () => false);

async function freeName(root, relative) {
  const { dir, name, ext } = path.parse(relative);
  for (let n = 2; n < 10000; n += 1) {
    const candidate = path.join(dir, `${name} (${n})${ext}`);
    if (!(await exists(path.join(root, candidate)))) return candidate;
  }
  throw new Error(`No free file name for ${relative}`);
}

// Never overwrites: a file already on disk is adopted on first sight, and a changed
// revision lands beside the old copy under a numbered name.
async function resolveTarget(root, relative, hasEntry) {
  if (!core.isConfined(relative)) throw new Error(`Refusing path outside the course folder: ${relative}`);
  if (!(await exists(path.join(root, relative)))) return { relative, adopt: false };
  if (!hasEntry) return { relative, adopt: true };
  return { relative: await freeName(root, relative), adopt: false };
}

// A copy avenue-harvest already saved in its original flat layout, if there is one.
async function findLegacy(root, course, topic) {
  const relative = core.plannedPath(course, topic, LEGACY_ROOT);
  return core.isConfined(relative) && (await exists(path.join(root, relative))) ? path.join(root, relative) : null;
}

async function atomicWrite(file, writer) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.part`;
  try {
    const result = await writer(temporary);
    await fsp.rename(temporary, file);
    return result;
  } catch (error) {
    await fsp.rm(temporary, { force: true });
    throw error;
  }
}

async function downloadTo(fetchFn, url, file, sleep) {
  let lastError;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchFn(url);
      if (!response.ok) throw new Error(`Download failed with ${response.status}`);
      if ((response.headers.get('content-type') || '').includes('text/html') && !HTML_OK.test(file)) {
        throw new Error('Brightspace sent a web page instead of the file; the session may have expired');
      }
      return await atomicWrite(file, async (temporary) => {
        const hash = crypto.createHash('sha256');
        let bytes = 0;
        const body = Readable.fromWeb(response.body);
        body.on('data', (chunk) => { hash.update(chunk); bytes += chunk.length; });
        await pipeline(body, fs.createWriteStream(temporary, { mode: 0o644 }));
        return { bytes, sha256: hash.digest('hex') };
      });
    } catch (error) {
      // A lapsed session will not come back by asking again; the job signs in and reruns instead.
      if (error.expired) throw error;
      lastError = error;
      if (attempt < DOWNLOAD_ATTEMPTS) await sleep(RETRY_BASE_MS * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

async function writeText(file, text) {
  return atomicWrite(file, async (temporary) => {
    await fsp.writeFile(temporary, text, { mode: 0o644 });
    return { bytes: Buffer.byteLength(text), sha256: crypto.createHash('sha256').update(text).digest('hex') };
  });
}

async function loadManifest(file) {
  try { return core.parseManifest(JSON.parse(await fsp.readFile(file, 'utf8'))); }
  catch (error) {
    if (error.code === 'ENOENT') return core.emptyManifest();
    throw new Error('The Brightspace ledger could not be read, so nothing was synced. Check avenue-manifest.json in the app data folder.');
  }
}

async function saveManifest(file, manifest) {
  await atomicWrite(file, (temporary) => fsp.writeFile(temporary, JSON.stringify(manifest, null, 2), { mode: 0o600 }));
}

// Announcement bodies are used by the board regardless of whether course files are saved.
function collectAnnouncements(crawled) {
  return crawled.flatMap(({ course, topics }) => topics
    .filter((topic) => topic.kind === 'announcement')
    .map((topic) => ({
      key: `avenue:${topic.orgUnitId}:${topic.id}`,
      noticeKey: `avenue:${topic.orgUnitId}:news-${topic.id}`,
      course: course.code,
      title: topic.title,
      html: topic.inlineBody,
      postedAt: topic.revision,
      url: `${origin()}/d2l/le/news/${topic.orgUnitId}/${topic.id}/view`,
    })));
}

const IGNORED_SHOWN = 12;

// Where a course's dates came from, and what was left out, so a missing deadline can be traced to its source.
function describeDeadlines(code, outcome) {
  const bySource = (prefix) => outcome.deadlines.filter((deadline) => deadline.id.startsWith(prefix)).length;
  const counts = `${bySource('dropbox-')} assignment folders, ${bySource('quiz-')} quizzes, ${bySource('calendar-')} calendar entries`;
  const ignored = outcome.ignored || [];
  const shown = ignored.slice(0, IGNORED_SHOWN).join('; ');
  const more = ignored.length > IGNORED_SHOWN ? `; and ${ignored.length - IGNORED_SHOWN} more` : '';
  const dated = outcome.deadlines.map((deadline) => `${deadline.title} (${String(deadline.dueAt).slice(0, 10)})`).join('; ');
  return `Brightspace: ${code} deadlines from ${counts}${dated ? `: ${dated}` : ''}.${ignored.length ? ` Not treated as deadlines: ${shown}${more}.` : ''}`;
}

function newCrawler(fetchFn, settings) {
  const http = {
    get: async (url) => {
      const response = await fetchFn(url);
      return { status: response.status, body: await response.text() };
    },
  };
  return new core.D2LCrawler(new core.D2LClient(http, { origin: origin() }), { kinds: settings.kinds, origin: origin() });
}

// The enrolled, active courses that are in the configuration, each tagged with its folder code.
async function selectCourses(crawler, config, log) {
  const enrolled = (await crawler.listCourses()).filter((course) => course.isActive);
  // No hand-written course list and nothing picked yet: every active enrolment is in scope.
  if (Array.isArray(config.avenueCourses) || config.courses.length === 0) {
    const selected = Array.isArray(config.avenueCourses) ? new Set(config.avenueCourses) : null;
    const courses = enrolled.filter((course) => !selected || selected.has(String(course.orgUnitId))).map((course) => ({
      ...course,
      code: matchCourse(course, config)?.folder || course.code || course.name,
      original: course,
    }));
    return { courses, enrolled };
  }
  const courses = [];
  const unmatched = [];
  for (const course of enrolled) {
    const entry = matchCourse(course, config);
    if (entry) courses.push({ ...course, code: entry.folder, original: course });
    else unmatched.push(`${course.code} ${course.name}`.trim());
  }
  const unused = config.courses.filter((entry) => !courses.some((course) => matchCourse(course, { courses: [entry] })));
  for (const entry of unused) log(`Brightspace: no enrolment matched "${entry.folder}" (looked for ${entry.avenueMatch.join(', ')}).`, 'error');
  if (unmatched.length) log(`Brightspace: not syncing ${unmatched.join('; ')}.`);
  if (courses.length === 0) throw new Error('None of the configured courses were found on Brightspace.');
  log(`Brightspace: ${courses.length} of ${enrolled.length} enrolled courses are in scope.`);
  return { courses, enrolled };
}

// A light pass for the board: enrolments, assignment folders with own submissions, quizzes and the calendar.
// No content tree, announcements or downloads, so it is cheap enough to run every few minutes.
async function runAvenueDeadlines(deps) {
  const { fetchFn, config, log = () => {} } = deps;
  const crawler = newCrawler(fetchFn, core.DEFAULT_SETTINGS);
  const { courses, enrolled } = await selectCourses(crawler, config, log);
  const deadlines = [];
  for (const course of courses) {
    const outcome = await crawler.crawlDeadlines(course);
    for (const deadline of outcome.deadlines) deadlines.push({ ...deadline, course: course.code });
  }
  return { courses: courses.length, enrolled, deadlines };
}

// One pass: crawl the configured courses, plan against the ledger, download what is new.
async function runAvenueSync(deps) {
  const { fetchFn, root, manifestFile, config, log = () => {}, setProgress = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => new Date(), platform = process.platform, downloads = true, downloadsAllowed = () => downloads } = deps;
  const settings = { ...core.DEFAULT_SETTINGS, concurrency: 3 };
  const crawler = newCrawler(fetchFn, settings);
  let manifest = downloads ? await loadManifest(manifestFile) : null;

  setProgress({ phase: 'crawling', done: 0, total: 0 });
  const { courses, enrolled } = await selectCourses(crawler, config, log);
  if (manifest) manifest = core.rememberCourses(manifest, courses);

  const work = [];
  const skips = {};
  const deadlines = [];
  const crawled = [];
  let unchanged = 0;
  for (const course of courses) {
    const outcome = await crawler.crawlCourse(course, { includeFiles: downloads && downloadsAllowed() });
    for (const deadline of outcome.deadlines) deadlines.push({ ...deadline, course: course.code });
    crawled.push({ course, topics: outcome.topics });
    if (outcome.skips.length) skips[course.orgUnitId] = outcome.skips;
    let queued = 0;
    if (downloads && downloadsAllowed()) {
      const plan = core.planCourse(course, outcome.topics, manifest, settings);
      unchanged += plan.unchanged;
      queued = plan.planned.length;
      for (const item of plan.planned) work.push({ ...item, course });
    }
    log(`Brightspace: ${course.code} has ${outcome.topics.length} items, ${queued} to fetch.`);
    log(describeDeadlines(course.code, outcome));
  }

  let done = 0;
  let downloaded = 0;
  let adopted = 0;
  let failed = 0;
  if (work.length) setProgress({ phase: 'downloading', done, total: work.length });
  const pool = new core.ConcurrencyPool(settings.concurrency);
  // The pool keeps running its other tasks after one throws, so a lapsed session is noted and the rest skipped.
  let expired = null;
  await pool.map(work, async ({ topic, path: planned, course }) => {
    if (expired || !downloadsAllowed()) return;
    try {
      const hasEntry = Boolean(manifest.entries[core.keyOf(topic)]);
      const legacy = hasEntry ? null : await findLegacy(root, course.original, topic);
      const target = legacy ? { relative: planned, adopt: true } : await resolveTarget(root, fitPlanned(root, planned, platform), hasEntry);
      const file = legacy || path.join(root, target.relative);
      let outcome;
      if (target.adopt) {
        outcome = { bytes: (await fsp.stat(file)).size };
        adopted += 1;
      } else {
        outcome = topic.inlineBody !== null ? await writeText(file, topic.inlineBody) : await downloadTo(fetchFn, topic.downloadUrl, file, sleep);
        downloaded += 1;
      }
      manifest = core.recordResult(manifest, topic, planned, 'ok', { bytes: outcome.bytes, savedAs: file, at: now().toISOString() });
    } catch (error) {
      if (error.expired) { expired = error; return; }
      failed += 1;
      manifest = core.recordResult(manifest, topic, planned, 'failed', { error: error.message });
      log(`Brightspace: ${topic.title} failed: ${error.message}`, 'error');
    }
    done += 1;
    setProgress({ phase: 'downloading', done, total: work.length });
  });

  // What did download is kept, so the rerun after signing in starts where this one stopped.
  if (expired) { await saveManifest(manifestFile, manifest); throw expired; }
  const finishedAt = now().toISOString();
  // A pass that downloaded nothing must not claim the courses are synced, or turning downloads on later would trust it.
  const downloadsFinished = downloads && downloadsAllowed();
  if (downloadsFinished) for (const course of courses) manifest = core.markCourseSynced(manifest, course.orgUnitId, finishedAt);
  if (manifest) await saveManifest(manifestFile, downloadsFinished ? { ...manifest, lastSyncedAt: finishedAt } : manifest);
  const skipped = core.countSkips(skips);
  const texts = collectAnnouncements(crawled);
  return { courses: courses.length, enrolled, downloaded, adopted, unchanged, failed, skipped, skips, deadlines, texts, finishedAt };
}

function summarize(result) {
  const parts = [`${result.downloaded} new`];
  if (result.adopted) parts.push(`${result.adopted} already on disk`);
  if (result.failed) parts.push(`${result.failed} failed`);
  const tail = result.skipped ? ` ${result.skipped} item${result.skipped === 1 ? '' : 's'} unreachable.` : '';
  return `Brightspace sync: ${parts.join(', ')} across ${result.courses} courses.${tail}`;
}

const listAvenueCourses = (fetchFn) => newCrawler(fetchFn, core.DEFAULT_SETTINGS).listCourses();

module.exports = { listAvenueCourses, runAvenueSync, runAvenueDeadlines, summarize, matchCourse, resolveTarget, loadManifest, describeDeadlines };
