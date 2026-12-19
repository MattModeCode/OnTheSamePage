'use strict';

const { sourceProgress } = require('./auto-done.cjs');

// A flood of new cards must not become a flood of calendar events: creations per pass, the rest next pass.
const MAX_CREATES_PER_PASS = 50;

const normalise = (value) => String(value).toUpperCase().replace(/[^A-Z0-9]/g, '');

// The calendar a course's deadlines go to, or null when the course is not configured.
function calendarFor(course, config) {
  if (config.calendarDestination) return config.calendarDestination;
  if (!course) return null;
  const wanted = normalise(course);
  const entry = config.courses.find((candidate) => [candidate.code, candidate.folder, candidate.calendar].some((name) => name && normalise(name) === wanted));
  return entry?.calendar || null;
}

// Puts one card on its course calendar. An event that already exists (the user's, or Vega's)
// is adopted instead of duplicated; a card that moved moves its event. Done cards keep theirs.
const noted = new Set();
let lastProblem = '';

async function applyCardToCalendar({ card, board, calendar, config, log = () => {} }) {
  if (!card.dueAt || card.status === 'archived') return 'skipped';
  const name = calendarFor(card.course, config);
  if (!name) {
    if (!noted.has(card.id)) {
      noted.add(card.id);
      log(`Calendar: no calendar is configured for "${card.course || 'no course'}", so "${card.title}" is on the board only.`);
    }
    return 'no-calendar';
  }
  const notes = ['Added by OnTheSamePage.', card.course, sourceProgress(card), card.url].filter(Boolean).join('\n');
  if (card.calendarEventId) {
    if (card.status === 'done' && !sourceProgress(card)) return 'kept';
    const eventId = await calendar.upsert({ calendar: name, eventId: card.calendarEventId, title: card.title, dueAt: card.dueAt, notes });
    if (eventId !== card.calendarEventId) board.setCalendarEvent(card.id, eventId);
    return 'moved';
  }
  const existing = await calendar.findMatch(name, card.title, card.dueAt);
  if (existing && !board.list().some((other) => other.id !== card.id && other.calendarEventId === existing.id)) {
    const eventId = existing.managed && Date.parse(existing.start) !== Date.parse(card.dueAt)
      ? await calendar.upsert({ calendar: name, eventId: existing.id, title: card.title, dueAt: card.dueAt, notes })
      : existing.id;
    board.setCalendarEvent(card.id, eventId);
    return 'adopted';
  }
  board.setCalendarEvent(card.id, await calendar.upsert({ calendar: name, title: card.title, dueAt: card.dueAt, notes }));
  return 'created';
}

// Brings events up to date. Cards without an event are always tried (an earlier pass may have
// failed); cards that have one are touched only when listed in `changedIds`. A calendar problem
// stops the pass and is reported once.
async function reconcileCalendar({ board, calendar, config, changedIds = new Set(), log = () => {} }) {
  const counts = { created: 0, adopted: 0, moved: 0, other: 0, deferred: 0 };
  for (const card of board.list().filter((item) => item.status === 'todo' || (item.status === 'done' && item.calendarEventId && changedIds.has(item.id)))) {
    if (card.calendarEventId && !changedIds.has(card.id)) continue;
    if (!card.calendarEventId && counts.created >= MAX_CREATES_PER_PASS) {
      // Only a card that would get an event counts; the rest are skipped without touching the calendar.
      if (card.dueAt && calendarFor(card.course, config)) counts.deferred += 1;
      continue;
    }
    try {
      const outcome = await applyCardToCalendar({ card, board, calendar, config, log });
      counts[outcome in counts ? outcome : 'other'] += 1;
    } catch (error) {
      // The same problem on every pass would fill the Activity page.
      if (error.message !== lastProblem) log(`Calendar: ${error.message}`, 'error');
      lastProblem = error.message;
      return { ...counts, stopped: error.message };
    }
  }
  lastProblem = '';
  if (counts.deferred) log(`Calendar: added ${counts.created} events; ${counts.deferred} more wait for the next pass.`);
  return counts;
}

module.exports = { applyCardToCalendar, reconcileCalendar, calendarFor, MAX_CREATES_PER_PASS };
