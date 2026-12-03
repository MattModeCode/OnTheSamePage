'use strict';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Whole month words only: "Decimal 5" and "(10 marks)" are not dates.
const MONTH_WORD = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const DEFAULT_HOUR = 23;
const DEFAULT_MINUTE = 59;
const MAX_LINKS = 8;

const TIME = '(?:(?:at|@|,)?\\s*(\\d{1,2})(?::(\\d{2}))?\\s*([ap])\\.?m\\.?)?';
const ISO = new RegExp(`(\\d{4})-(\\d{2})-(\\d{2})(?:[ T]+(\\d{1,2}):(\\d{2}))?`);
const MONTH_FIRST = new RegExp(`\\b(${MONTH_WORD})\\b\\.?\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\s*${TIME}`, 'i');
const DAY_FIRST = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_WORD})\\b\\.?(?:,?\\s+(\\d{4}))?\\s*${TIME}`, 'i');

function build({ year, month, day, hour, minute }) {
  const date = new Date(year, month, day, hour, minute, 0, 0);
  const valid = date.getFullYear() === year && date.getMonth() === month && date.getDate() === day;
  return valid ? date : null;
}

const ANY_TIME = /(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b/i;

function clock(hourText, minuteText, meridiem, source = '') {
  // A time written before the date ("12:00 pm on Nov 9") is not part of the date match.
  if (hourText === undefined || meridiem === undefined) {
    const loose = source.match(ANY_TIME);
    if (!loose) return { hour: DEFAULT_HOUR, minute: DEFAULT_MINUTE };
    [, hourText, minuteText, meridiem] = loose;
  }
  let hour = Number(hourText) % 12;
  if (meridiem.toLowerCase() === 'p') hour += 12;
  return { hour, minute: Number(minuteText || 0) };
}

// With no year written, the nearest occurrence to `now` wins, so a January deadline read in
// December means next year and a September one read in October means the one just gone.
function yearFor(month, day, now) {
  const candidates = [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1];
  const dated = candidates.map((year) => build({ year, month, day, hour: 12, minute: 0 })).filter(Boolean);
  dated.sort((a, b) => Math.abs(a - now) - Math.abs(b - now));
  return dated.length ? dated[0].getFullYear() : now.getFullYear();
}

// Returns a Date in the machine's own time zone, or null when the text holds no date.
function parseDate(text, now = new Date()) {
  const source = String(text ?? '');
  const iso = source.match(ISO);
  if (iso) {
    return build({ year: +iso[1], month: +iso[2] - 1, day: +iso[3], hour: iso[4] ? +iso[4] : DEFAULT_HOUR, minute: iso[5] ? +iso[5] : DEFAULT_MINUTE });
  }
  const named = source.match(MONTH_FIRST);
  const swapped = named ? null : source.match(DAY_FIRST);
  const hit = named || swapped;
  if (!hit) return null;
  const monthName = named ? hit[1] : hit[2];
  const dayText = named ? hit[2] : hit[1];
  const month = MONTHS.indexOf(monthName.toLowerCase().slice(0, 3));
  const day = Number(dayText);
  const year = hit[3] ? Number(hit[3]) : yearFor(month, day, now);
  return build({ year, month, day, ...clock(hit[4], hit[5], hit[6], source) });
}

const KINDS = [
  [/mid-?term|\btest\b/i, 'midterm'],
  [/\bexam\b/i, 'exam'],
  [/quiz/i, 'quiz'],
  [/lab/i, 'lab'],
];
const classify = (title) => (KINDS.find(([pattern]) => pattern.test(title)) || [null, 'assignment'])[1];
const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

// Each row is the text of its cells, in order. Every row that carries a date and a name is
// kept: a table header has no date, so it drops out without a special case.
// A row may carry `href` and `progress` properties (assignmentRows sets them); `pageUrl` resolves a relative
// href and defaults to `source`, which the sync already passes as the page address.
function parseRows(rows, { now = new Date(), source = '', pageUrl = '' } = {}) {
  const items = [];
  for (const row of rows) {
    const cells = row.map(clean).filter(Boolean);
    // A cell that says "due" is the deadline; otherwise the first cell that holds a date.
    const due = cells.findIndex((cell) => /\bdue\b/i.test(cell) && parseDate(cell, now));
    const dated = due === -1 ? cells.findIndex((cell) => parseDate(cell, now)) : due;
    if (dated === -1) continue;
    const title = cells.find((cell, index) => index !== dated && /[a-z]{3}/i.test(cell) && !parseDate(cell, now));
    if (!title) continue;
    items.push({
      title, dueAt: parseDate(cells[dated], now).toISOString(), kind: classify(title), source,
      ...progressFields(row.progress), ...urlField(row.href, pageUrl || source),
    });
  }
  return items;
}

// Progress is only trusted when it is a whole-number fraction with a real total, so a garbled
// "10/9" or "5/0" leaves the card without a bar instead of showing a wrong one.
function validProgress(done, total) {
  const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
  return isCount(done) && isCount(total) && total > 0 && done <= total ? { done, total } : null;
}

function progressFields(progress) {
  const valid = progress && validProgress(progress.done, progress.total);
  return valid ? { progressDone: valid.done, progressTotal: valid.total } : {};
}

function urlField(href, base) {
  if (!href) return {};
  try {
    const url = new URL(href, base || undefined);
    return /^https?:$/.test(url.protocol) ? { url: url.href } : {};
  } catch { return {}; }
}

const ASSIGNMENT_DIV = /<div\b[^>]*class="[^"]*\bassignment-link\b[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
const text = (html) => clean(html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&'));

// The bar follows its assignment-link line directly: <div class="assignmentProgress"> ... <span
// class="assignmentProgressText">3/9</span>. Closed and not-yet-released lines have no such block, and the
// search stops at the next assignment-link so one line never borrows its neighbour's progress.
const PROGRESS_BLOCK = /^\s*<div\b[^>]*class="[^"]*\bassignmentProgress\b[^"]*"[^>]*>[\s\S]*?<span\b[^>]*class="[^"]*\bassignmentProgressText\b[^"]*"[^>]*>\s*(\d{1,9})\s*\/\s*(\d{1,9})\s*<\/span>/i;

function assignmentEntries(html) {
  const source = String(html ?? '');
  const lines = [...source.matchAll(ASSIGNMENT_DIV)];
  return lines.map((line, index) => {
    const link = line[1].match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    const after = source.slice(line.index + line[0].length, lines[index + 1]?.index ?? source.length);
    const bar = after.match(PROGRESS_BLOCK);
    const href = link ? (link[1].match(/\bhref\s*=\s*"([^"]*)"/i) || [])[1] : '';
    return {
      name: link ? text(link[2]) : text(line[1]),
      rest: link ? text(line[1].replace(link[0], '')) : '',
      href: href ? href.replace(/&amp;/g, '&') : '',
      progress: bar ? validProgress(Number(bar[1]), Number(bar[2])) : null,
    };
  });
}

// Course pages list work as <div class="assignment-link"> lines, not table rows: the name is the
// link (or the whole line while the work is still locked), and "(Due date: ...)" follows it.
// Each row is [name, rest-of-line] with `href` and `progress` riding along for parseRows.
function assignmentRows(html) {
  return assignmentEntries(html)
    .filter((entry) => entry.name)
    .map(({ name, rest, href, progress }) => Object.assign([name, rest], { href, progress }));
}

// Map of assignment title to { done, total } for the lines that show a valid progress bar.
function assignmentProgress(html) {
  const progress = new Map();
  for (const entry of assignmentEntries(html)) {
    if (entry.name && entry.progress) progress.set(entry.name, entry.progress);
  }
  return progress;
}

// Child's Math keeps each course's work behind its own .../student_admin.php page, linked from the home page by course name.
const LINK_HINT = /assign|homework|quiz|test|exam|midterm|due|schedule|deadline|problem|student_admin/i;

// Same-site links worth opening to find deadlines, deduplicated and capped.
function discoverLinks(links, pageUrl) {
  const seen = new Set();
  const found = [];
  for (const link of links) {
    let url;
    try { url = new URL(link.href, pageUrl); } catch { continue; }
    url.hash = '';
    if (url.hostname !== new URL(pageUrl).hostname || !LINK_HINT.test(`${link.text} ${url.pathname}`)) continue;
    if (/logout|disconnect|login/i.test(url.href) || seen.has(url.href)) continue;
    seen.add(url.href);
    found.push(url.href);
  }
  return found.slice(0, MAX_LINKS);
}

module.exports = { parseDate, parseRows, assignmentRows, assignmentProgress, discoverLinks, classify };
