'use strict';

const fsp = require('node:fs/promises');
const path = require('node:path');
const core = require('./core.cjs');
const { fitRelative } = require('../path-fit.cjs');

const MAX_ATTEMPTS = 3;
const MAX_HEIGHT = 720;
const normalise = (value) => String(value).toUpperCase().replace(/[^A-Z0-9]/g, '');

const describeSection = (section) => [section.courseCode, section.courseName, section.sectionName, section.termName].filter(Boolean).join(' | ');

// A section scores one point for each of the course's needles it contains (the offering name counts
// double, being the most specific). The best score wins only when it is alone: a tie is reported with
// its candidates, never guessed, so it can be pinned with `echo.sectionId`.
function scoreSection(section, needles) {
  const haystack = normalise(`${section.courseCode} ${section.courseName} ${section.sectionName}`);
  return needles.reduce((total, { text, weight }) => total + (text && haystack.includes(text) ? weight : 0), 0);
}

function resolveSections(config, enrollments) {
  const resolved = [];
  const problems = [];
  for (const entry of config.courses) {
    if (!entry.echo) continue;
    if (entry.echo.sectionId) { resolved.push({ entry, sectionId: entry.echo.sectionId }); continue; }
    const needles = [{ text: normalise(entry.echo.offering), weight: 2 }, ...(entry.echo.match || []).map((text) => ({ text: normalise(text), weight: 1 }))];
    const scored = enrollments.map((section) => ({ section, score: scoreSection(section, needles) })).filter(({ score }) => score > 0);
    const best = Math.max(0, ...scored.map(({ score }) => score));
    const hits = scored.filter(({ score }) => score === best).map(({ section }) => section);
    if (hits.length === 1) { resolved.push({ entry, sectionId: hits[0].sectionId }); continue; }
    const listed = hits.slice(0, 8).map((section) => `${describeSection(section)} [${section.sectionId}]`).join('; ');
    problems.push(`${entry.folder}: ${hits.length === 0 ? 'no Echo360 section matched' : `${hits.length} sections matched equally (${listed})`}; pin one with echo.sectionId in config/courses.json.`);
  }
  return { resolved, problems };
}

// A copy that is already there, including hand-named ones like "<stem>-topic.mp4".
async function findOnDisk(directory, stem) {
  let names = [];
  try { names = await fsp.readdir(directory); } catch { return null; }
  const hit = names.find((name) => name.startsWith(`${stem}.`) || name.startsWith(`${stem}-`));
  return hit ? path.join(directory, hit) : null;
}

async function atomicWrite(file, writer) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.part`;
  try {
    await writer(temporary);
    await fsp.rename(temporary, file);
  } catch (error) {
    await fsp.rm(temporary, { force: true });
    throw error;
  }
}

async function loadLedger(file) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return { version: 1, lessons: {} };
    throw new Error('The Echo360 ledger could not be read, so nothing was synced. Check echo-manifest.json in the app data folder.');
  }
}

const saveLedger = (file, ledger) => atomicWrite(file, (temporary) => fsp.writeFile(temporary, JSON.stringify(ledger, null, 2), { mode: 0o600 }));

// The renditions the player API lists, best picture at or under MAX_HEIGHT.
function pickRendition(files) {
  const video = files.filter((file) => !file.isAudio && file.height > 0).sort((a, b) => b.height - a.height);
  return video.find((file) => file.height <= MAX_HEIGHT) || video[video.length - 1] || null;
}

async function runEchoSync(deps) {
  const {
    origin, fetchFn, root, ledgerFile, config, findPlaylist, downloadVideo,
    log = () => {}, setProgress = () => {}, now = () => new Date(), platform = process.platform,
  } = deps;
  const http = { fetchImpl: fetchFn };
  let ledger = await loadLedger(ledgerFile);
  const record = (lessonId, patch) => {
    const lesson = ledger.lessons[lessonId] || {};
    ledger = { ...ledger, lessons: { ...ledger.lessons, [lessonId]: { ...lesson, ...patch } } };
  };

  setProgress({ phase: 'crawling', done: 0, total: 0 });
  const enrollments = core.parseEnrollments(await core.getJson(core.enrollmentsUrl(origin), http));
  const { resolved, problems } = resolveSections(config, enrollments);
  for (const problem of problems) log(`Echo360: ${problem}`, 'error');
  const synced = new Set(resolved.map(({ sectionId }) => sectionId));
  const unsynced = enrollments.filter((section) => !synced.has(section.sectionId));
  if (unsynced.length > 0) log(`Echo360: not syncing ${unsynced.length} enrolled sections: ${unsynced.slice(0, 8).map(describeSection).join('; ')}.`);
  if (resolved.length === 0) throw new Error('No configured Echo360 section was found.');

  const work = [];
  let waiting = 0;
  let upcoming = 0;
  for (const { entry, sectionId } of resolved) {
    let lectures;
    try {
      lectures = (await core.getJson(core.syllabusUrl(origin, sectionId), http).then((payload) => core.parseSyllabus(payload, { sectionId })))
        .filter((lecture) => lecture.publishedAt);
    } catch (error) {
      // A lapsed session is not one stale section: it ends the run so the job can sign in and retry.
      if (error.expired) throw error;
      // One stale or unreachable section must not stop the other courses.
      log(`Echo360: ${entry.folder}: could not read its lectures (${error.message}).`, 'error');
      continue;
    }
    const ordinals = core.assignOrdinals(lectures);
    const ordered = [...lectures].sort((a, b) => ordinals.get(a.lessonId) - ordinals.get(b.lessonId));
    for (const lecture of ordered) {
      if (!core.isDownloadable(lecture)) {
        // A session that has not happened yet has no recording to wait for.
        if (Date.parse(lecture.publishedAt) > now().getTime()) upcoming += 1; else waiting += 1;
        continue;
      }
      const stem = core.lectureStem({ courseFolder: entry.folder, publishedAt: lecture.publishedAt, ordinal: ordinals.get(lecture.lessonId) });
      work.push({ lecture, entry, stem });
    }
    log(`Echo360: ${entry.folder} has ${lectures.length} lectures.`);
  }

  const counts = { downloaded: 0, adopted: 0, failed: 0, waiting, upcoming, missingTranscripts: 0 };
  let done = 0;
  setProgress({ phase: 'downloading', done, total: work.length });

  for (const { lecture, entry, stem: fullStem } of work) {
    const state = ledger.lessons[lecture.lessonId] || {};
    // Windows only: a long course folder path shortens the names so the whole path stays under the limit.
    const [media, recordings, folder, videoName] = fitRelative(root, ['_media', 'recordings', entry.folder, `${fullStem}.mp4`], { platform });
    const stem = videoName.slice(0, -'.mp4'.length);
    const videoDir = path.join(root, media, recordings, folder);
    const transcriptDir = path.join(root, media, 'transcripts');

    // Transcripts first: a small call that also works when the video does not.
    if (state.transcript?.status !== 'ok') {
      const onDisk = await findOnDisk(transcriptDir, stem);
      if (onDisk) { record(lecture.lessonId, { stem, transcript: { status: 'ok', path: onDisk } }); counts.adopted += 1; }
      else {
        try {
          const raw = await core.getText(core.transcriptUrl(origin, lecture.lessonId, lecture.mediaId, 'vtt'), http);
          const vtt = core.renderTranscript(raw, 'vtt');
          const txt = core.renderTranscript(raw, 'txt');
          await atomicWrite(path.join(transcriptDir, `${stem}.vtt`), (file) => fsp.writeFile(file, vtt));
          await atomicWrite(path.join(transcriptDir, `${stem}.txt`), (file) => fsp.writeFile(file, txt));
          record(lecture.lessonId, { stem, transcript: { status: 'ok', path: path.join(transcriptDir, `${stem}.vtt`) } });
          counts.downloaded += 1;
        } catch (error) {
          if (error.expired) throw error;
          // Captions often appear after the recording does; try again next run without spending attempts.
          if (error.notFound || /empty|Could not read/.test(error.message)) { counts.missingTranscripts += 1; record(lecture.lessonId, { stem, transcript: { status: 'pending', error: error.message } }); }
          else { counts.failed += 1; log(`Echo360: transcript for ${stem} failed: ${error.message}`, 'error'); record(lecture.lessonId, { stem, transcript: { status: 'failed', error: error.message } }); }
        }
      }
    }

    const video = state.video || {};
    if (video.status !== 'ok' && (video.attempts || 0) < MAX_ATTEMPTS) {
      const onDisk = await findOnDisk(videoDir, stem);
      if (onDisk) { record(lecture.lessonId, { stem, video: { status: 'ok', path: onDisk } }); counts.adopted += 1; }
      else {
        const target = path.join(videoDir, `${stem}.mp4`);
        try {
          let url = null;
          try {
            const properties = await core.getJson(core.playerPropertiesUrl(origin, lecture.lessonId, lecture.mediaId), { ...http, attempts: 1 });
            url = pickRendition(core.parseMediaFiles(properties))?.url || null;
          } catch (error) { if (error.expired) throw error; }
          if (!url) url = await findPlaylist(lecture);
          if (!url) throw new Error('No video stream was found for this lecture.');
          await atomicWrite(target, (file) => downloadVideo({ url, file }));
          const { size } = await fsp.stat(target);
          if (size === 0) { await fsp.rm(target); throw new Error('The downloaded video was empty.'); }
          record(lecture.lessonId, { stem, video: { status: 'ok', path: target, bytes: size, at: now().toISOString() } });
          counts.downloaded += 1;
          log(`Echo360: saved ${stem}.mp4`, 'success');
        } catch (error) {
          if (error.expired) throw error;
          counts.failed += 1;
          record(lecture.lessonId, { stem, video: { status: 'failed', attempts: (video.attempts || 0) + 1, error: error.message } });
          log(`Echo360: video for ${stem} failed: ${error.message}`, 'error');
        }
      }
    }
    await saveLedger(ledgerFile, ledger);
    done += 1;
    setProgress({ phase: 'downloading', done, total: work.length });
  }

  return { sections: resolved.length, lectures: work.length, ...counts, problems };
}

function summarize(result) {
  const parts = [`${result.downloaded} new file${result.downloaded === 1 ? '' : 's'}`];
  if (result.adopted) parts.push(`${result.adopted} already on disk`);
  if (result.failed) parts.push(`${result.failed} failed`);
  if (result.waiting) parts.push(`${result.waiting} past sessions with no recording yet`);
  if (result.upcoming) parts.push(`${result.upcoming} upcoming`);
  if (result.missingTranscripts) parts.push(`${result.missingTranscripts} transcripts not ready`);
  return `Echo360 sync: ${parts.join(', ')} across ${result.sections} sections.`;
}

module.exports = { runEchoSync, summarize, resolveSections, findOnDisk, pickRendition };
