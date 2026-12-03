'use strict';

const { classify } = require('../sync/childsmath/parse.cjs');
const { findSameDeadline } = require('./match.cjs');
const { tidyTitle } = require('./titles.cjs');
const { applyAutoDone } = require('./auto-done.cjs');

const DAY_MS = 24 * 60 * 60 * 1000;
// A deadline that was already this far gone when first seen is history, not work to do.
const STALE_ON_FIRST_SIGHT_DAYS = 7;
const normalise = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const ADOPTABLE = ['ai', 'manual'];
const compact = (value) => String(value).toUpperCase().replace(/[^A-Z0-9]/g, '');

function isHistory(board, sourceKey, dueAt, now) {
  const known = board.list().some((card) => card.sourceKey === sourceKey);
  return !known && Date.parse(dueAt) < now.getTime() - STALE_ON_FIRST_SIGHT_DAYS * DAY_MS;
}

function save(board, item, now, changes) {
  if (isHistory(board, item.sourceKey, item.dueAt, now)) return;
  if (!board.list().some((card) => card.sourceKey === item.sourceKey)) {
    // Claude, or the user (typed in, or imported from Vega's old board), may have entered this deadline first:
    // the card moves to the structured source, keeping its calendar event, and the source's title and date win.
    const earlier = findSameDeadline(board, item);
    if (earlier && ADOPTABLE.includes(earlier.source)) board.rekey(earlier.id, { source: item.source, sourceKey: item.sourceKey });
    // A second structured source (the course calendar) repeating a deadline adds nothing.
    else if (earlier && item.duplicateOk) return;
  }
  const result = board.upsertFromSource(item);
  if (result.change !== 'unchanged') changes.push(result);
  const completion = applyAutoDone(board, result.card, item);
  if (completion) changes.push(completion);
}

// Assignment folders with a due date, straight from Avenue. No AI involved.
function ingestAvenue(board, deadlines, now = new Date()) {
  const changes = [];
  // Dropbox and quiz dates first, so the calendar's repeats of them can be recognised.
  const ordered = [...deadlines].sort((a, b) => Number(a.id.startsWith('calendar-')) - Number(b.id.startsWith('calendar-')));
  for (const deadline of ordered) {
    save(board, {
      source: 'avenue', sourceKey: `avenue:${deadline.orgUnitId}:${deadline.id}`,
      course: deadline.course, title: deadline.title, kind: classify(deadline.title), dueAt: deadline.dueAt,
      url: deadline.url, submittedAt: deadline.submittedAt,
      // Calendar entries repeat dropbox and quiz dates, so a match with another card means nothing new.
      duplicateOk: deadline.id.startsWith('calendar-'),
    }, now, changes);
  }
  return changes;
}

// Which configured course a Child's Math item belongs to: a code in its own text, else the configured default.
function courseForChildsMath(item, config) {
  const text = compact(`${item.page} ${item.title}`);
  // The whole code ("MATH 1ZA3"), else its last word ("1ZA3"): a link may read "Math 1A03/1ZA3 F26".
  const named = config.courses.find((entry) => entry.code && text.includes(compact(entry.code)))
    || config.courses.find((entry) => entry.code && text.includes(compact(entry.code.split(/\s+/).pop())));
  return named?.code || config.childsMath?.course || '';
}

// LON-CAPA serves one subject (physics): a code in the item's text wins, else `loncapa.course`.
function courseForLoncapa(item, config) {
  const text = compact(`${item.page} ${item.title}`);
  const named = config.courses.find((entry) => entry.code && text.includes(compact(entry.code)));
  return named?.code || config.loncapa?.course || '';
}

// Progress and link a source reported; a field the item lacks is left out so the card keeps what it has.
function carried(item) {
  const { progressDone, progressTotal, url, progressConfirmed } = item;
  return {
    url,
    ...(progressConfirmed !== false && Number.isSafeInteger(progressDone) && Number.isSafeInteger(progressTotal)
      && progressTotal > 0 && progressDone >= 0 && progressDone <= progressTotal ? { progressDone, progressTotal } : {}),
  };
}

function ingestLoncapa(board, items, config, now = new Date()) {
  const changes = [];
  for (const item of items) {
    save(board, {
      source: 'loncapa', sourceKey: `loncapa:${normalise(item.page || item.source)}|${normalise(item.title)}`,
      course: courseForLoncapa(item, config), title: tidyTitle(item.title), kind: item.kind, dueAt: item.dueAt, ...carried(item),
    }, now, changes);
  }
  return changes;
}

function ingestChildsMath(board, items, config, now = new Date()) {
  const changes = [];
  for (const item of items) {
    save(board, {
      source: 'childsmath', sourceKey: `childsmath:${normalise(item.page || item.source)}|${normalise(item.title)}`,
      course: courseForChildsMath(item, config), title: tidyTitle(item.title), kind: item.kind, dueAt: item.dueAt, ...carried(item),
    }, now, changes);
  }
  return changes;
}

module.exports = { ingestAvenue, ingestChildsMath, courseForChildsMath, ingestLoncapa, courseForLoncapa };
