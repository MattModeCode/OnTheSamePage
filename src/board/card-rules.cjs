'use strict';

// The rules for a ticket that need no database: cleaning input, checking a card from another device, working
// out what an edit changes and settling two cards for one deadline. The desktop's SQLite board (store.cjs) and
// the iPhone's in-memory one (src/mobile/board.cjs) both use these, so every device decides the same way.

const { CARD_GROUPS, mergeCards, toReplica, clampStamps } = require('../replica/merge.cjs');
const { winnerId } = require('../replica/clash.cjs');
const { LATEST_DUE_YEAR, cleanSubtasks } = require('../ai/ticket.cjs');

const KINDS = Object.freeze(['assignment', 'midterm', 'exam', 'lab', 'quiz', 'other']);
const MAX_TITLE = 200;
const MAX_COURSE = 60;
const STATUSES = Object.freeze(['todo', 'done', 'archived']);
const SOURCES = Object.freeze(['avenue', 'echo', 'childsmath', 'loncapa', 'ai', 'manual']);
const MAX_PROGRESS = 100000;
const MAX_SOURCE_KEY = 200;
// A replicated stamp is never trusted further ahead of this computer's clock than this.
const MAX_STAMP_AHEAD_MS = 5 * 60 * 1000;
const DEVICE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isoOrNull = (value) => {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
};

class BoardError extends Error {
  constructor(message, code = 400) {
    super(message);
    this.code = code;
  }
}

const mustBeText = (value, name) => { if (value !== null && value !== undefined && typeof value !== 'string') throw new BoardError(`${name} must be text.`); };

function cleanTitle(value) {
  mustBeText(value, 'title');
  const title = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!title) throw new BoardError('A card needs a title.');
  if (title.length > MAX_TITLE) throw new BoardError(`A title can be at most ${MAX_TITLE} characters.`);
  return title;
}

function cleanCourse(value) {
  mustBeText(value, 'course');
  const course = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (course.length > MAX_COURSE) throw new BoardError(`A course can be at most ${MAX_COURSE} characters.`);
  return course;
}

function cleanKind(value) {
  const kind = value ?? 'assignment';
  if (!KINDS.includes(kind)) throw new BoardError(`kind must be one of ${KINDS.join(', ')}.`);
  return kind;
}

// Cards keep due dates as UTC ISO strings so ordering and comparisons are plain string and number work.
function cleanDue(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new BoardError('dueAt must be an ISO 8601 date.');
  const time = Date.parse(value);
  if (Number.isNaN(time) || new Date(time).getUTCFullYear() > LATEST_DUE_YEAR) throw new BoardError('dueAt must be an ISO 8601 date.');
  return new Date(time).toISOString();
}

function checkedSubtasks(value) {
  try { return cleanSubtasks(value); }
  catch (error) { throw new BoardError(error.message); }
}

// Match repeated titles one-to-one so importing the same checklist twice is harmless.
function mergeSubtasks(existing, incoming) {
  const subtasks = existing.map((task) => ({ ...task }));
  const unmatched = [...subtasks];
  for (const task of incoming) {
    const index = unmatched.findIndex((other) => other.title === task.title);
    if (index < 0) subtasks.push(task);
    else {
      unmatched[index].done ||= task.done;
      unmatched.splice(index, 1);
    }
  }
  return subtasks;
}

// Only explicit edits override later course-site refreshes.
function checkedEdits(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BoardError('Invalid ticket edits.');
  const edits = {};
  if ('title' in value) edits.title = cleanTitle(value.title);
  if ('course' in value) edits.course = cleanCourse(value.course);
  if ('kind' in value) edits.kind = cleanKind(value.kind);
  return edits;
}

function cleanCount(value, name) {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value < 0 || value > MAX_PROGRESS) throw new BoardError(`${name} must be a whole number from 0 to ${MAX_PROGRESS}.`);
  return value;
}

function cleanUrl(value) {
  if (value === null || value === undefined || value === '') return null;
  mustBeText(value, 'url');
  let url;
  try { url = new URL(value); } catch { throw new BoardError('url must be a web address.'); }
  if (!/^https?:$/.test(url.protocol)) throw new BoardError('url must be a web address.');
  return url.href;
}

const groupOf = (field) => Object.keys(CARD_GROUPS).find((group) => CARD_GROUPS[group].includes(field));

// A stamp from another computer names a device id, and is never later than a few minutes from now here.
function checkedStamps(stamps, nowMs) {
  const named = Object.fromEntries(Object.entries(stamps && typeof stamps === 'object' ? stamps : {})
    .filter(([, value]) => typeof value?.by === 'string' && DEVICE_ID.test(value.by)));
  return clampStamps(named, nowMs + MAX_STAMP_AHEAD_MS);
}

// Remote cards come from another computer, so every field is checked before it is stored.
function checkedReplica(remote, nowMs) {
  if (!remote || typeof remote !== 'object' || typeof remote.id !== 'string' || !remote.id) throw new BoardError('A replicated card needs an id.');
  if (!STATUSES.includes(remote.status)) throw new BoardError('A replicated card has an unknown status.');
  if (!SOURCES.includes(remote.source) || typeof remote.sourceKey !== 'string' || !remote.sourceKey || remote.sourceKey.length > MAX_SOURCE_KEY) {
    throw new BoardError('A replicated card needs a known source and key.');
  }
  if (remote.doneBy !== null && remote.doneBy !== undefined && !['user', 'auto'].includes(remote.doneBy)) throw new BoardError('A replicated card has an unknown doneBy.');
  return {
    ...remote, subtasks: checkedSubtasks(remote.subtasks), edits: checkedEdits(remote.edits),
    title: cleanTitle(remote.title), course: cleanCourse(remote.course), kind: cleanKind(remote.kind),
    dueAt: cleanDue(remote.dueAt), sourceDueAt: cleanDue(remote.sourceDueAt), duePinned: Boolean(remote.duePinned),
    doneAt: cleanDue(remote.doneAt), submittedAt: cleanDue(remote.submittedAt), url: cleanUrl(remote.url),
    progressDone: cleanCount(remote.progressDone, 'progressDone'), progressTotal: cleanCount(remote.progressTotal, 'progressTotal'),
    createdAt: isoOrNull(remote.createdAt), updatedAt: isoOrNull(remote.updatedAt), stamps: checkedStamps(remote.stamps, nowMs),
  };
}

// What an edit by hand changes on a card. Text edits are also kept in `edits`, so a site refresh cannot undo them.
function patchChanges(card, input) {
  const next = {
    title: 'title' in input ? cleanTitle(input.title) : card.title,
    course: 'course' in input ? cleanCourse(input.course) : card.course,
    kind: 'kind' in input ? cleanKind(input.kind) : card.kind,
    dueAt: 'dueAt' in input ? cleanDue(input.dueAt) : card.dueAt,
  };
  next.duePinned = card.source !== 'manual' && next.dueAt !== card.dueAt ? true : card.duePinned;
  const changes = Object.fromEntries(Object.entries(next).filter(([field, value]) => value !== card[field]));
  const edits = checkedEdits(changes);
  if (Object.keys(edits).length) changes.edits = { ...card.edits, ...edits };
  if ('subtasks' in input) {
    const subtasks = checkedSubtasks(input.subtasks);
    if (JSON.stringify(subtasks) !== JSON.stringify(card.subtasks)) changes.subtasks = subtasks;
  }
  return changes;
}

// Two cards for one source key: which id survives, and the survivor with the other merged in as if it were the
// same card. `sameId` is a local card that already has the remote card's id under another key, or null.
function settleClash(local, remote, sameId) {
  const keepId = winnerId(remote.sourceKey, local.id, remote.id);
  const localWins = keepId === local.id;
  const winner = localWins ? toReplica(local)
    : toReplica(sameId ? mergeCards([toReplica(sameId)], [remote]).cards[0] : remote);
  const loser = { ...toReplica(localWins ? remote : local), id: keepId };
  const { cards, changedIds } = mergeCards([winner], [loser]);
  return { keepId, localWins, merged: toReplica(cards[0]), changed: !localWins || changedIds.length > 0 };
}

module.exports = {
  KINDS, BoardError, cleanTitle, cleanCourse, cleanKind, cleanDue, cleanCount, cleanUrl,
  checkedSubtasks, mergeSubtasks, groupOf, checkedReplica, patchChanges, settleClash,
};
