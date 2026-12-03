'use strict';

const { isSourceComplete } = require('../board/auto-done.cjs');

// Which open cards are due soon enough for a notification right now. Pure: the clock, the settings and what was
// already sent come in, and the notifications to show (plus the keys to remember) come out.

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
// More than this at once (the first run after turning notifications on) becomes one summary.
const MAX_INDIVIDUAL = 3;

const keyOf = (card, minutes) => `${card.id}|${card.dueAt}|${minutes}`;

// With the due time and the clock it names the calendar day, so work due later today never reads as "tomorrow".
function untilLabel(leftMs, { dueMs, now, timeZone } = {}) {
  if (leftMs >= 20 * HOUR_MS && leftMs < 36 * HOUR_MS && Number.isFinite(dueMs) && Number.isFinite(now)) {
    const day = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone });
    if (day(dueMs) === day(now)) return 'today';
    if (day(dueMs) === day(now + DAY_MS)) return 'tomorrow';
    return `in ${Math.round(leftMs / HOUR_MS)} hours`;
  }
  if (leftMs < HOUR_MS) { const minutes = Math.max(1, Math.round(leftMs / MINUTE_MS)); return `in ${minutes} minute${minutes === 1 ? '' : 's'}`; }
  if (leftMs < 20 * HOUR_MS) { const hours = Math.round(leftMs / HOUR_MS); return `in ${hours} hour${hours === 1 ? '' : 's'}`; }
  // A day-before reminder fires a little early or late; it should still read as tomorrow.
  if (leftMs < 36 * HOUR_MS) return 'tomorrow';
  return `in ${Math.round(leftMs / DAY_MS)} days`;
}

function whenLabel(dueMs, { locale, timeZone } = {}) {
  const options = { timeZone };
  const day = new Date(dueMs).toLocaleDateString(locale, { ...options, weekday: 'short', day: 'numeric', month: 'short' });
  const time = new Date(dueMs).toLocaleTimeString(locale, { ...options, hour: 'numeric', minute: '2-digit' });
  return `${day}, ${time}`;
}

// sent: a Set of keys already shown. Returns { notifications: [{ cardId, title, body }], keys: [...] }.
// A reminder fires once its offset has been reached and the card is still ahead; after sleep several offsets can have
// passed together, and only the nearest one is shown, with the others marked as sent. Overdue and finished cards never notify.
function dueReminders({ cards, sent, now, notifications, locale, timeZone }) {
  const offsets = (notifications?.offsets ?? []).filter((offset) => offset.enabled).map((offset) => offset.minutes).sort((a, b) => a - b);
  if (!notifications?.enabled || offsets.length === 0) return { notifications: [], keys: [] };
  const keys = [];
  const due = [];
  for (const card of cards) {
    const dueMs = card.status === 'todo' && !isSourceComplete(card) && card.dueAt ? Date.parse(card.dueAt) : NaN;
    if (!Number.isFinite(dueMs) || dueMs <= now) continue;
    const reached = offsets.filter((minutes) => now >= dueMs - minutes * MINUTE_MS);
    if (reached.length === 0) continue;
    const fresh = reached.filter((minutes) => !sent.has(keyOf(card, minutes)));
    if (fresh.length === 0) continue;
    keys.push(...fresh.map((minutes) => keyOf(card, minutes)));
    // The smallest offset reached is the nearest to the due time, so its wording is the truest.
    due.push({ card, dueMs });
  }
  due.sort((a, b) => a.dueMs - b.dueMs);
  const single = (card, dueMs) => ({
    cardId: card.id,
    title: `Due ${untilLabel(dueMs - now, { dueMs, now, timeZone })}: ${card.title}`,
    body: `${card.course ? `${card.course} · ` : ''}${whenLabel(dueMs, { locale, timeZone })}`,
  });
  if (due.length <= MAX_INDIVIDUAL) return { notifications: due.map(({ card, dueMs }) => single(card, dueMs)), keys };
  const soonest = due[0];
  return {
    notifications: [{
      cardId: soonest.card.id,
      title: `${due.length} things are due soon`,
      body: due.slice(0, 3).map(({ card }) => card.title).join(', ') + (due.length > 3 ? `, and ${due.length - 3} more` : ''),
    }],
    keys,
  };
}

module.exports = { dueReminders, keyOf, untilLabel, whenLabel, MAX_INDIVIDUAL };
