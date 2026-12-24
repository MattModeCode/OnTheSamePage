'use strict';

const { SOURCE_NAMES } = require('../board/auto-done.cjs');

// What the Activity page tells the student. Every event has an audience: "user" events are the few things worth
// reading (a deadline appeared or moved, work finished, files arrived, something needs you); everything else is
// "detail", kept for working out why a source stopped. An event written before audiences existed is detail.

const AUDIENCES = Object.freeze(['user', 'detail']);
const CATEGORIES = Object.freeze(['new', 'moved', 'done', 'notice', 'files', 'needs-you', 'problem']);
const VISIBLE_CATEGORIES = new Set(['new', 'moved', 'done', 'notice']);
const isVisible = (event) => event?.audience === 'user' && VISIBLE_CATEGORIES.has(event.category);
const MAX_COURSE = 60;
const MAX_MESSAGE = 400;

const DUE = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
const when = (iso, options) => (iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleString(options?.locale, { ...DUE, timeZone: options?.timeZone }) : null);
const endSentence = (text) => (text.endsWith('.') ? text : `${text}.`);
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

const user = (category, message, extra = {}) => ({ audience: 'user', category, message, kind: extra.kind ?? 'success', ...(extra.course ? { course: extra.course } : {}) });

// One board change from a source or from auto check-off: { card, change } with change from the board store.
function cardEvent({ card, change, automatic: sourceAction = false }, { automatic = sourceAction, locale, timeZone } = {}) {
  const course = card.course || undefined;
  const due = when(card.dueAt, { locale, timeZone });
  const withCard = (event) => card.id ? { ...event, cardId: card.id } : event;
  switch (change) {
    case 'created': return withCard(user('new', due ? endSentence(`${card.title} is due ${due}`) : `${card.title} was added without a date.`, { course }));
    case 'moved': return withCard(user('moved', due ? endSentence(`${card.title} moved to ${due}`) : `${card.title} lost its due date.`, { course }));
    case 'renamed': return withCard(user('moved', `Renamed to ${card.title}.`, { course }));
    case 'finished': {
      if (!automatic) return withCard(user('done', `${card.title} is finished.`, { course }));
      const source = SOURCE_NAMES[card.source];
      const reason = card.source === 'avenue' ? 'confirmed your submission' : 'shows all required problems complete';
      return withCard(user('done', source ? `${card.title} was checked off. ${source} ${reason}.` : `${card.title} was checked off for you.`, { course }));
    }
    case 'reopened': {
      const source = SOURCE_NAMES[card.source];
      if (!automatic || !source) return withCard(user('moved', `${card.title} is back on the board.`, { course }));
      const reason = card.source === 'avenue'
        ? 'Brightspace now shows the assignment as unsubmitted'
        : `${source} now shows ${card.progressDone} of ${card.progressTotal} problems complete`;
      return withCard(user('moved', `${card.title} is back on the board. ${reason}.`, { course }));
    }
    default: return null;
  }
}

const noticesEvent = (count) => (count > 0 ? user('notice', `${plural(count, 'new notice')} from Brightspace.`) : null);
const foundEvent = (count) => (count > 0 ? user('new', `${plural(count, 'deadline')} found in announcements or files.`) : null);
const filesEvent = (count) => (count > 0 ? user('files', `${plural(count, 'new file')} saved from Brightspace.`) : null);
const needsYou = (message) => user('needs-you', message, { kind: 'error' });
const problem = (message) => user('problem', message, { kind: 'error' });

// A stored or live event, cleaned: unknown audiences and categories fall back, text is bounded, nothing else passes.
function groupItems(event) {
  if (event?.audience !== 'user' || !Array.isArray(event.items)) return {};
  return { items: event.items.slice(0, 100).filter((entry) => typeof entry?.cardId === 'string' && typeof entry.message === 'string')
    .map(({ cardId, message }) => ({ cardId: cardId.slice(0, 128), message: message.slice(0, MAX_MESSAGE) })) };
}

function normalizeEvent(event) {
  const audience = AUDIENCES.includes(event?.audience) ? event.audience : 'detail';
  return {
    id: String(event?.id ?? ''),
    time: Number.isFinite(event?.time) ? event.time : Date.now(),
    message: String(event?.message ?? '').slice(0, MAX_MESSAGE),
    kind: ['info', 'success', 'error'].includes(event?.kind) ? event.kind : 'info',
    audience,
    ...groupItems(event),
    ...(audience === 'user' && CATEGORIES.includes(event?.category) ? { category: event.category } : {}),
    ...(typeof event?.cardId === 'string' && event.cardId ? { cardId: event.cardId.slice(0, 128) } : {}),
    ...(typeof event?.course === 'string' && event.course ? { course: event.course.slice(0, MAX_COURSE) } : {}),
  };
}

module.exports = { AUDIENCES, CATEGORIES, cardEvent, noticesEvent, foundEvent, filesEvent, needsYou, problem, normalizeEvent, isVisible };
