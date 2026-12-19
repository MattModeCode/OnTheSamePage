'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { eventTimes, EVENT_MINUTES } = require('./board/event-times.cjs');

const HELPER_TIMEOUT_MS = 30 * 1000;
// The access request waits for the person to answer the system prompt.
const ACCESS_TIMEOUT_MS = 5 * 60 * 1000;
const MATCH_WINDOW_HOURS = 24;
const MIN_SIMILARITY = 0.6;
const STOP_WORDS = new Set(['the', 'an', 'of', 'due', 'for', 'and', 'to', 'in', 'on']);

function helperPath(resources = process.resourcesPath, exists = fs.existsSync) {
  const candidates = [path.join(resources || '', 'calendar-helper'), path.join(__dirname, '..', 'build', 'calendar-helper')];
  const found = candidates.find((candidate) => candidate && exists(candidate));
  if (!found) throw new Error('The calendar helper is not built. Run "npm run build:helper" and restart the app.');
  return found;
}

// One request in, one reply out. The helper exits after each call, so it holds no state or locks.
function runHelper(request, { spawnFn = spawn, helper = helperPath(), timeoutMs = HELPER_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(helper, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('The calendar helper did not answer in time.')); }, timeoutMs);
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', (error) => { clearTimeout(timer); reject(new Error(`The calendar helper could not start: ${error.message}`)); });
    child.on('close', () => {
      clearTimeout(timer);
      let reply;
      try { reply = JSON.parse(out.trim().split('\n').pop() || ''); }
      catch { reject(new Error(`The calendar helper gave no usable answer.${err ? ` ${err.trim().slice(0, 200)}` : ''}`)); return; }
      if (reply.error) reject(new Error(reply.error)); else resolve(reply);
    });
    child.stdin.end(JSON.stringify(request));
  });
}

const MIN_CONTAINED_WORDS = 2;
// Times and dates inside a title ("11:30-12:20", "5pm", "Oct 28") say when, not which item.
const WHEN = /\b\d{1,2}(?::\d{2})?\s*[ap]\.?m\b|\b\d{1,2}:\d{2}(?:\s*-\s*\d{1,2}:\d{2})?|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b/g;
// "a" is an article unless it labels something ("Part A"); the same goes for any lone letter.
const LABELS = new Set(['part', 'section', 'version', 'group', 'form', 'set', 'tutorial', 'lab', 'test', 'quiz', 'exam', 'midterm', 'assignment', 'problem', 'question']);
// Numbers after these are ranges ("Ch 1-3", "pages 4 to 9"), not the item's own number.
const RANGE_WORDS = new Set(['ch', 'chapter', 'chapters', 'page', 'pages', 'pp', 'problems', 'questions', 'sections']);
function words(text) {
  const tokens = String(text).toLowerCase().replace(/['\u2019]s\b/g, '').replace(WHEN, ' ').match(/[a-z0-9]+/g) ?? [];
  const kept = [];
  let inRange = false;
  tokens.forEach((token, index) => {
    const isNumber = /^\d+$/.test(token);
    if (inRange && isNumber) return;
    inRange = RANGE_WORDS.has(token);
    if (STOP_WORDS.has(token) && token !== 'a') return;
    if (token.length === 1 && !isNumber && !LABELS.has(tokens[index - 1])) return;
    kept.push(token);
  });
  return kept;
}
// A word with a digit, or a lone letter, names which item it is: "3", "1a", "B".
const numbers = (list) => list.filter((word) => /\d/.test(word) || (word.length === 1));
// Two identifier lists agree when one begins with the other: "Quiz 1" and "Quiz 1 (Ch 1-3)" do, "Quiz 1" and "Quiz 2" do not.
const nested = (a, b) => { const [short, long] = a.length <= b.length ? [a, b] : [b, a]; return short.every((n, i) => long[i] === n); };

// "Assign" and "assignment" are one word: the shorter is a prefix of the longer, at four letters or more.
const sameWord = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

// Two titles are the same item when they share most words and a number, when both have one,
// so "Assignment 5" never matches "Assignment 4" entered for the same day. A short title whose words
// all appear in a longer one ("Midterm Exam" in "SOCPSY 1Z03 Midterm Exam (open book...)") matches too.
// `ignore` holds words that say nothing about which deadline it is, such as the course's own code.
function similar(a, b, ignore = []) {
  const skip = new Set(ignore.flatMap(words));
  const left = words(a).filter((word) => !skip.has(word));
  const right = words(b).filter((word) => !skip.has(word));
  if (left.length === 0 || right.length === 0) return false;
  const [numsLeft, numsRight] = [numbers(left), numbers(right)];
  if (numsLeft.length && numsRight.length && !nested(numsLeft, numsRight)) return false;
  const [uniqueLeft, uniqueRight] = [[...new Set(left)], [...new Set(right)]];
  const shared = uniqueLeft.filter((word) => uniqueRight.some((other) => sameWord(word, other))).length;
  const [shorter, longer] = uniqueLeft.length <= uniqueRight.length ? [uniqueLeft, uniqueRight] : [uniqueRight, uniqueLeft];
  const contained = shorter.length >= MIN_CONTAINED_WORDS && shorter.every((word) => longer.some((other) => sameWord(word, other)));
  return contained || shared / (uniqueLeft.length + uniqueRight.length - shared) >= MIN_SIMILARITY;
}

// Apple Calendar exists only on the Mac; elsewhere every call does nothing and the board stays the only list.
const NO_CALENDAR = Object.freeze({
  status: async () => 'unavailable',
  requestAccess: async () => false,
  choices: async () => [],
  ensureCalendar: async () => null,
  findMatch: async () => null,
  upsert: async () => null,
  remove: async () => false,
});

function createCalendar({ run = runHelper, platform = process.platform } = {}) {
  if (platform !== 'darwin') return NO_CALENDAR;
  return {
    status: async () => (await run({ cmd: 'status' })).status,
    requestAccess: async () => (await run({ cmd: 'access' }, { timeoutMs: ACCESS_TIMEOUT_MS })).granted,
    choices: async () => (await run({ cmd: 'choices' })).calendars,
    ensureCalendar: (name) => run({ cmd: 'ensureCalendar', name }),

    // Personal events must already start at the ticket time.
    async findMatch(calendar, title, dueAt) {
      const centre = new Date(dueAt).getTime();
      const from = new Date(centre - MATCH_WINDOW_HOURS * 3600 * 1000).toISOString();
      const to = new Date(centre + MATCH_WINDOW_HOURS * 3600 * 1000).toISOString();
      const { events } = await run({ cmd: 'list', calendar, from, to });
      const matches = events.filter((event) => similar(event.title, title));
      // Prefer an exact start, then a managed event from the old end-at-deadline layout.
      return matches.find((event) => Date.parse(event.start) === centre)
        || matches.find((event) => event.managed && Date.parse(event.end) === centre
          && Date.parse(event.start) === centre - EVENT_MINUTES * 60_000)
        || null;
    },

    async upsert({ calendar, eventId, title, dueAt, notes }) {
      return (await run({ cmd: 'upsert', calendar, eventId, title, notes, ...eventTimes(dueAt) })).eventId;
    },

    remove: async (eventId) => (await run({ cmd: 'remove', eventId })).removed,
  };
}

module.exports = { createCalendar, runHelper, helperPath, similar, EVENT_MINUTES };
