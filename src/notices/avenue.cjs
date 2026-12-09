'use strict';

const { cardIdFor } = require('../board/card-id.cjs');
const { findSameDeadline } = require('../board/match.cjs');
const { firstSentence } = require('./text.cjs');
const { htmlToText } = require('./html.cjs');

const DAY_MS = 86_400_000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DATE = new RegExp(
  `(?:^|[.!?]\\s+|\\n)\\s*(?:due(?: date)?|deadline):?\\s+(`
  + '(\\d{4})-(\\d{2})-(\\d{2})[T ](\\d{2}):(\\d{2})(?::(\\d{2}))?(Z|[+-]\\d{2}:\\d{2})'
  + `|(${MONTHS.join('|')}) (\\d{1,2}), (\\d{4})(?: at|,) (\\d{1,2}):(\\d{2}) (a\\.?m\\.?|p\\.?m\\.?) (EST|EDT|UTC))(?=[ \t]*(?:$|\\n|[.!?](?:\\s|$)))`,
  'gi',
);
const DUE_MENTION = /\b(?:due|deadline)\b/gi;

// Only a single explicit date with a year, time and time zone becomes a ticket.
function explicitDueDate(text) {
  if ([...text.matchAll(DUE_MENTION)].length !== 1) return null;
  const [match] = text.matchAll(DATE);
  if (!match) return null;
  let [, , year, month, day, hour, minute, second = '00', zone, name, naturalDay, naturalYear, naturalHour, naturalMinute, meridiem, naturalZone] = match;
  if (name) {
    year = naturalYear;
    month = MONTHS.findIndex((value) => value.toLowerCase() === name.toLowerCase()) + 1;
    day = naturalDay;
    if (+naturalHour < 1 || +naturalHour > 12) return null;
    hour = +naturalHour % 12 + (meridiem.toLowerCase().startsWith('p') ? 12 : 0);
    minute = naturalMinute;
    zone = { EST: '-05:00', EDT: '-04:00', UTC: 'Z' }[naturalZone.toUpperCase()];
  }
  const pad = (value) => String(value).padStart(2, '0');
  const date = `${year}-${pad(month)}-${pad(day)}`;
  const check = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(check.getTime()) || check.toISOString().slice(0, 10) !== date || +hour > 23) return null;
  const due = new Date(`${date}T${pad(hour)}:${minute}:${second}${zone.toUpperCase()}`);
  return Number.isFinite(due.getTime()) ? due.toISOString() : null;
}

function importAvenueNotices({ sources, notices, board, now = new Date() }) {
  const result = { added: 0, changed: false, cards: [] };
  const cardsByKey = new Map(board.list().map((card) => [card.sourceKey, card]));
  for (const source of sources) {
    if (!source.noticeKey || !source.title?.trim()) continue;
    const text = source.text ?? htmlToText(source.html);
    const previous = notices.get(cardIdFor(source.noticeKey));
    const posted = Date.parse(source.postedAt);
    const postedAt = Number.isFinite(posted) ? new Date(posted).toISOString() : null;
    const sameRevision = previous && (previous.summaryBy === 'ai' || postedAt)
      && previous.postedAt === postedAt && previous.title === source.title
      && previous.course === source.course && previous.url === (source.url ?? null);
    if (!sameRevision && (previous || !postedAt || now.getTime() - posted <= 21 * DAY_MS)) {
      const { change } = notices.upsertFromSource({
        sourceKey: source.noticeKey, course: source.course, title: source.title,
        summary: firstSentence(text), readFull: Boolean(source.url), postedAt, url: source.url,
      });
      if (change === 'created') result.added++;
      if (change !== 'unchanged') result.changed = true;
    }

    const sourceKey = `${source.noticeKey}:deadline`;
    const dueAt = explicitDueDate(text);
    if (!dueAt) continue;
    const gap = Date.parse(dueAt) - now.getTime();
    const existing = cardsByKey.get(sourceKey);
    if ((!existing && gap < -7 * DAY_MS) || gap > 400 * DAY_MS) continue;
    const fields = { source: 'avenue', sourceKey, course: source.course, title: source.title, text, kind: 'other', dueAt, url: source.url };
    if (!existing && findSameDeadline(board, { ...fields, course: board.resolveCourse(fields) })) continue;
    const entry = board.upsertFromSource(fields);
    cardsByKey.set(sourceKey, entry.card);
    if (entry.change !== 'unchanged') result.cards.push(entry);
  }
  return result;
}

module.exports = { explicitDueDate, importAvenueNotices };
