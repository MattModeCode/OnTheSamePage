'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runEchoSync, resolveSections, pickRendition } = require('../src/sync/echo/sync.cjs');

const FIXTURES = path.join(__dirname, 'fixtures', 'echo');
const fixture = (name) => fs.readFile(path.join(FIXTURES, name), 'utf8');
const ORIGIN = 'https://echo360.ca';
const VTT = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello class.\n\n00:00:04.000 --> 00:00:06.000\nToday is attitudes.\n';
const config = { courses: [{ folder: 'SOCPSY 1Z03', echo: { offering: 'SOCPSY_1Z03_instr05_2269', match: ['1Z03'] } }] };
const STEM_1 = 'SOCPSY-1Z03-L01-2026-09-08';
const STEM_2 = 'SOCPSY-1Z03-L02-2026-09-15';

const text = (body, status = 200) => new Response(body, { status });

function fakeEcho(overrides = {}) {
  const calls = [];
  const fetchFn = async (url) => {
    const { pathname } = new URL(url);
    calls.push(pathname);
    if (overrides.html) return text('<html>Sign in</html>');
    if (pathname === '/user/enrollments') return text(await fixture('enrollments.json'));
    if (pathname.endsWith('/syllabus')) return text(await fixture('syllabus.json'));
    if (pathname.endsWith('/transcript-file')) return overrides.noTranscript ? text('', 404) : text(VTT);
    if (pathname.endsWith('/player-properties')) return overrides.noProperties ? text('', 404) : text(await fixture('player-properties.json'));
    return text('', 404);
  };
  return { fetchFn, calls };
}

async function setup() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ots-echo-'));
  return { root: path.join(directory, 'First Year'), ledgerFile: path.join(directory, 'echo-manifest.json') };
}

function recorder(behaviour = async ({ file }) => fs.writeFile(file, 'video-bytes')) {
  const downloads = [];
  return { downloads, downloadVideo: async (job) => { downloads.push(job.url); return behaviour(job); } };
}

const run = (paths, extra) => runEchoSync({ ...paths, origin: ORIGIN, config, findPlaylist: async () => null, ...extra });
const exists = (file) => fs.access(file).then(() => true, () => false);

test('saves each ready lecture and its transcript under the existing naming', async () => {
  const paths = await setup();
  const { fetchFn } = fakeEcho();
  const video = recorder();
  const result = await run(paths, { fetchFn, downloadVideo: video.downloadVideo });
  assert.equal(result.failed, 0);
  assert.equal(result.waiting, 1, 'the lecture still processing is waited for, not failed');
  for (const stem of [STEM_1, STEM_2]) {
    assert.ok(await exists(path.join(paths.root, '_media/recordings/SOCPSY 1Z03', `${stem}.mp4`)));
    assert.ok(await exists(path.join(paths.root, '_media/transcripts', `${stem}.vtt`)));
    assert.equal(await fs.readFile(path.join(paths.root, '_media/transcripts', `${stem}.txt`), 'utf8'), 'Hello class. Today is attitudes.\n');
  }
  assert.ok(video.downloads.every((url) => url.includes('hd1.m3u8')), 'picks the 720p rendition');
});

test('a second run fetches nothing', async () => {
  const paths = await setup();
  await run(paths, { fetchFn: fakeEcho().fetchFn, downloadVideo: recorder().downloadVideo });
  const { fetchFn, calls } = fakeEcho();
  const video = recorder();
  const result = await run(paths, { fetchFn, downloadVideo: video.downloadVideo });
  assert.equal(result.downloaded, 0);
  assert.equal(video.downloads.length, 0);
  assert.ok(!calls.some((call) => call.endsWith('/transcript-file') || call.endsWith('/player-properties')));
});

test('adopts a hand-named recording already on disk', async () => {
  const paths = await setup();
  const existing = path.join(paths.root, '_media/recordings/SOCPSY 1Z03', `${STEM_1}-intro.mp4`);
  await fs.mkdir(path.dirname(existing), { recursive: true });
  await fs.writeFile(existing, 'mine');
  const video = recorder();
  const result = await run(paths, { fetchFn: fakeEcho().fetchFn, downloadVideo: video.downloadVideo });
  assert.ok(result.adopted >= 1);
  assert.equal(video.downloads.length, 1, 'only the other lecture is downloaded');
  assert.equal(await fs.readFile(existing, 'utf8'), 'mine');
  assert.ok(!(await exists(path.join(paths.root, '_media/recordings/SOCPSY 1Z03', `${STEM_1}.mp4`))));
});

test('falls back to the page sniffer when the player API gives no streams', async () => {
  const paths = await setup();
  const seen = [];
  const video = recorder();
  await run(paths, {
    fetchFn: fakeEcho({ noProperties: true }).fetchFn,
    downloadVideo: video.downloadVideo,
    findPlaylist: async (lecture) => { seen.push(lecture.lessonId); return 'https://cdn.example/master.m3u8'; },
  });
  assert.equal(seen.length, 2);
  assert.deepEqual(video.downloads, ['https://cdn.example/master.m3u8', 'https://cdn.example/master.m3u8']);
});

test('a failing download is retried only three times, and the transcript still lands', async () => {
  const paths = await setup();
  const video = recorder(async () => { throw new Error('ffmpeg exited 1'); });
  for (let attempt = 0; attempt < 5; attempt += 1) await run(paths, { fetchFn: fakeEcho().fetchFn, downloadVideo: video.downloadVideo });
  assert.equal(video.downloads.length, 6, 'two lectures, three attempts each');
  assert.ok(await exists(path.join(paths.root, '_media/transcripts', `${STEM_1}.vtt`)));
  assert.ok(!(await exists(path.join(paths.root, '_media/recordings/SOCPSY 1Z03', `${STEM_1}.mp4`))));
  assert.ok(!(await exists(path.join(paths.root, '_media/recordings/SOCPSY 1Z03', `${STEM_1}.mp4.part`))));
});

test('a transcript that is not ready yet is retried without spending attempts', async () => {
  const paths = await setup();
  const first = await run(paths, { fetchFn: fakeEcho({ noTranscript: true }).fetchFn, downloadVideo: recorder().downloadVideo });
  assert.equal(first.missingTranscripts, 2);
  assert.equal(first.failed, 0);
  const second = await run(paths, { fetchFn: fakeEcho().fetchFn, downloadVideo: recorder().downloadVideo });
  assert.ok(await exists(path.join(paths.root, '_media/transcripts', `${STEM_2}.txt`)));
  assert.equal(second.missingTranscripts, 0);
});

test('a signed-out response stops the run instead of saving a login page', async () => {
  const paths = await setup();
  await assert.rejects(run(paths, { fetchFn: fakeEcho({ html: true }).fetchFn, downloadVideo: recorder().downloadVideo }), /signed you out/);
});

test('section matching reports missing and ambiguous sections instead of guessing', () => {
  const sections = [
    { sectionId: 'a', courseCode: 'SOCPSY 1Z03', courseName: '', sectionName: 'C01' },
    { sectionId: 'b', courseCode: 'SOCPSY 1Z03', courseName: '', sectionName: 'C02' },
  ];
  const ambiguous = resolveSections(config, sections);
  assert.equal(ambiguous.resolved.length, 0);
  assert.match(ambiguous.problems[0], /2 sections matched/);
  assert.match(resolveSections(config, []).problems[0], /no Echo360 section matched/);
  const pinned = resolveSections({ courses: [{ folder: 'X', echo: { offering: 'X', sectionId: 'pinned' } }] }, []);
  assert.equal(pinned.resolved[0].sectionId, 'pinned');
});

test('prefers the best picture at or under 720p', () => {
  const files = [{ url: 'a', height: 1080 }, { url: 'b', height: 720 }, { url: 'c', height: 360 }, { url: 'd', height: 0, isAudio: true }];
  assert.equal(pickRendition(files).url, 'b');
  assert.equal(pickRendition([{ url: 'a', height: 1080 }]).url, 'a');
  assert.equal(pickRendition([]), null);
});

test('one section that cannot be read does not stop the others', async () => {
  const paths = await setup();
  const { fetchFn: base } = fakeEcho();
  const fetchFn = async (url) => (new URL(url).pathname.includes('/stale-section/') ? text('', 500) : base(url));
  const two = { courses: [{ folder: 'MATH 1ZC3', echo: { sectionId: 'stale-section' } }, ...config.courses] };
  const logs = [];
  const result = await runEchoSync({ ...paths, origin: ORIGIN, config: two, findPlaylist: async () => null, fetchFn, downloadVideo: recorder().downloadVideo, log: (message) => logs.push(message) });
  assert.equal(result.failed, 0);
  assert.ok(logs.some((message) => /MATH 1ZC3: could not read/.test(message)));
  assert.ok(await exists(path.join(paths.root, '_media/recordings/SOCPSY 1Z03', `${STEM_1}.mp4`)));
});

test('a section whose lectures come back signed out stops the run instead of being skipped', async () => {
  const paths = await setup();
  const { fetchFn: base } = fakeEcho();
  const fetchFn = async (url) => (new URL(url).pathname.endsWith('/syllabus') ? text('', 401) : base(url));
  await assert.rejects(run(paths, { fetchFn, downloadVideo: recorder().downloadVideo }), (error) => error.expired === true);
});
