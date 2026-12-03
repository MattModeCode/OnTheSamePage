'use strict';

const { parseDate, classify } = require('../childsmath/parse.cjs');

// LON-CAPA writes due dates through timeToHumanString: "today at 11:59 pm", "tomorrow at 9:00 am",
// "Thursday at 11:59 pm" within the week, "in 3 hours", and otherwise "Thu, Nov 5 at 11:59 pm"
// (with the year when it is not this year).
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const TIME = /(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\b/i;
const DEFAULT_HOUR = 23;
const DEFAULT_MINUTE = 59;
const MAX_ROLES = 6;

const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

function atTime(day, text) {
  const time = String(text).match(TIME);
  const date = new Date(day);
  if (!time) date.setHours(DEFAULT_HOUR, DEFAULT_MINUTE, 0, 0);
  else date.setHours((Number(time[1]) % 12) + (time[3].toLowerCase() === 'p' ? 12 : 0), Number(time[2] || 0), 0, 0);
  return date;
}

// The date in the text after "Due", as a Date, or null.
function parseDue(text, now = new Date()) {
  const source = clean(text);
  const relative = source.match(/\bin\s+(\d+)\s+(minute|hour|day|week)s?\b/i);
  if (relative) {
    const unit = { minute: 60e3, hour: 3600e3, day: 86400e3, week: 7 * 86400e3 }[relative[2].toLowerCase()];
    return new Date(now.getTime() + Number(relative[1]) * unit);
  }
  const absolute = parseDate(source, now);
  if (absolute) return absolute;
  if (/\btoday\b/i.test(source)) return atTime(now, source);
  if (/\btomorrow\b/i.test(source)) return atTime(new Date(now.getTime() + 86400e3), source);
  if (/\byesterday\b/i.test(source)) return atTime(new Date(now.getTime() - 86400e3), source);
  const weekday = source.toLowerCase().match(new RegExp(`\\b(last\\s+)?(${WEEKDAYS.join('|')})\\b`));
  if (weekday) {
    const target = WEEKDAYS.indexOf(weekday[2]);
    let offset = (target - now.getDay() + 7) % 7;
    if (weekday[1]) offset = offset === 0 ? -7 : offset - 7;
    return atTime(new Date(now.getTime() + offset * 86400e3), source);
  }
  return null;
}

// READ_LONCAPA_ROW_ICONS: the in-page reader that builds `rows` must also collect `icons` for each row, the
// basenames of every <img src> in the row (e.g. "navmap.correct.gif"), because a problem's solved state is
// only drawn as a status icon under /adm/lonIcons/, never as text. Without `icons` every problem reads as
// unsolved, so progress stays at 0 instead of guessing.
//   navmap.correct.gif  solved          navmap.excused.gif  excused (counts as done)
//   navmap.open.gif     open, unsolved  navmap.wrong.gif    tried, wrong
//   navmap.partial.gif  partly right    navmap.ellipsis.gif pending    navmap.closed.gif  closed
const READ_LONCAPA_ROW_ICONS = 'Each navmap row passed to parseNavRows needs icons: the basename of every <img src> in the row, '
  + 'for example ["navmap.correct.gif"]. Without them no problem can read as solved.';
const SOLVED_ICONS = new Set(['navmap.correct.gif', 'navmap.excused.gif']);
// Whole-cell status words only: "Partially correct", "Not correct" and "Incorrect" are not solved.
const SOLVED_TEXT = /^(?:correct|excused|solved)\.?$/i;
const UNSOLVED_TEXT = /^(?:partially correct|not correct|incorrect|open|closed|not yet open|pending|unattempted)\.?$/i;
const STATUS_ICON = /^navmap\.(?:correct|excused|open|wrong|partial|ellipsis|closed)\.gif$/;
const isStatusIcon = (icon) => STATUS_ICON.test(String(icon).split(/[?#]/)[0].split('/').pop().toLowerCase());
const isSolved = (icons, statusCells) => (
  icons.some((icon) => SOLVED_ICONS.has(String(icon).split(/[?#]/)[0].split('/').pop().toLowerCase()))
  || statusCells.some((cell) => SOLVED_TEXT.test(cell))
);

// Rows from the course contents page (navmaps): { cells: [text...], link: resource title, icons?: [basename...] }.
// The page lists folders ("assignment 6") as rows with no date, each followed by its problems, every one
// "Due by Sunday, Nov 8 at 11:59 pm". A folder is one deadline, so its problems fold into one item named for
// it, due when its last problem is. A problem outside any folder stands alone. "Open ..." is an opening
// date, not a deadline. Each problem row (a "(3 parts)" problem is still one row) counts toward its folder's
// progressTotal, and toward progressDone when solved or excused. A problem not yet open has no due cell but
// still counts, so the total is the whole folder.
function parseNavRows(rows, { now = new Date(), source = '', page = '' } = {}) {
  const groups = new Map();
  const counts = new Map();
  let folder = '';
  for (const row of rows) {
    const cells = (row.cells || []).map(clean).filter(Boolean);
    const dueCell = cells.find((cell) => /\b(?:was\s+)?due\b/i.test(cell));
    const name = clean(row.link) || cells.find((cell) => cell !== dueCell && /[a-z]{3}/i.test(cell)) || '';
    // A folder heading is a lone name with no due date, no `.problem` filename and no status icon (folder, page
    // and spacer icons are fine). Any other row is a problem, whatever its title, so one not yet open still counts.
    const icons = Array.isArray(row.icons) ? row.icons : [];
    const isHeading = !dueCell && cells.length === 1 && Boolean(name) && !/\.problem\b/i.test(name)
      && !icons.some(isStatusIcon);
    const isProblem = !isHeading && Boolean(name || dueCell);
    if (isHeading) folder = name;
    const title = folder || name;
    if (isProblem && title) {
      const statusCells = cells.filter((cell) => cell !== dueCell && !cell.includes(name));
      const known = counts.get(title) || { done: 0, total: 0, confirmed: true };
      const solved = isSolved(icons, statusCells);
      const reported = solved || icons.some(isStatusIcon) || statusCells.some((cell) => UNSOLVED_TEXT.test(cell));
      counts.set(title, { done: known.done + Number(solved), total: known.total + 1, confirmed: known.confirmed && reported });
    }
    if (!dueCell) continue;
    const dueAt = parseDue(dueCell.replace(/^.*?\bdue\b(?:\s+by\b)?/i, ''), now);
    if (!dueAt || !title) continue;
    const known = groups.get(title);
    if (!known || dueAt > new Date(known.dueAt)) groups.set(title, { title, dueAt: dueAt.toISOString(), kind: classify(title), source, page });
  }
  return [...groups.values()].map((item) => {
    const { done, total, confirmed } = counts.get(item.title);
    return { ...item, progressDone: done, progressTotal: total, ...(confirmed ? {} : { progressConfirmed: false }) };
  });
}

// The roles page lists each course with a "Select" button whose onclick is enterrole(form,'st./macphys/<id>',...),
// which posts newrole to /adm/roles. The same fields as a query string select the role. Student roles start "st.".
const ENTER_ROLE = /enterrole\(\s*this\.form\s*,\s*'([^']+)'/g;

function studentRoles(html, pageUrl) {
  const roles = [];
  const source = String(html ?? '');
  for (const { 1: role, index } of source.matchAll(ENTER_ROLE)) {
    if (!role.startsWith('st.') || roles.some((known) => known.role === role)) continue;
    const url = new URL('/adm/roles', pageUrl);
    url.searchParams.set('selectrole', '1');
    url.searchParams.set('newrole', role);
    url.searchParams.set(role, '1');
    const start = source.lastIndexOf('<tr', index);
    const end = source.indexOf('</tr>', index);
    const row = start >= 0 && end >= index && end - start < 3000 ? source.slice(start, end) : '';
    const label = row.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 96);
    roles.push({ role, url: url.href, label: '', ...(label && { displayName: label }) });
  }
  return roles.slice(0, MAX_ROLES);
}

module.exports = { parseDue, parseNavRows, studentRoles, READ_LONCAPA_ROW_ICONS };
