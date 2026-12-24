'use strict';

const { classify } = require('../sync/childsmath/parse.cjs');
const { findSameDeadline } = require('./match.cjs');
const { tidyTitle } = require('./titles.cjs');
const { applyAutoDone } = require('./auto-done.cjs');
const { resolveCourse } = require('./course.cjs');

const DAY_MS = 24 * 60 * 60 * 1000;
// A deadline that was already this far gone when first seen is history, not work to do.
const STALE_ON_FIRST_SIGHT_DAYS = 7;
const normalise = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const ADOPTABLE = ['ai', 'manual'];

function isHistory(board, sourceKey, dueAt, now) {
  const known = board.list().some((card) => card.sourceKey === sourceKey);
  return !known && Date.parse(dueAt) < now.getTime() - STALE_ON_FIRST_SIGHT_DAYS * DAY_MS;
}

function save(board, item, now, changes, config) {
  if (isHistory(board, item.sourceKey, item.dueAt, now)) return;
  if (!board.list().some((card) => card.sourceKey === item.sourceKey)) {
    // Claude, or the user (typed in, or imported from Vega's old board), may have entered this deadline first:
    // the card moves to the structured source, keeping its calendar event, and the source's title and date win.
    const earlier = findSameDeadline(board, { ...item, course: board.resolveCourse(item, config) });
    if (earlier && ADOPTABLE.includes(earlier.source)) board.rekey(earlier.id, { source: item.source, sourceKey: item.sourceKey });
    // A second structured source (the course calendar) repeating a deadline adds nothing.
    else if (earlier && item.duplicateOk) return;
  }
  const result = board.upsertFromSource(item, config);
  if (result.change !== 'unchanged') changes.push(result);
  const completion = applyAutoDone(board, result.card, item);
  if (completion) changes.push(completion);
}

// Assignment folders with a due date, straight from Brightspace. No AI involved.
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

const courseForChildsMath = (item, config) => resolveCourse({ ...item, pageUrl: item.source, source: 'childsmath' }, config);
const courseForLoncapa = (item, config) => resolveCourse({ ...item, pageUrl: item.source, source: 'loncapa' }, config);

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
      source: 'loncapa', sourceKey: `loncapa:${normalise(item.pageKey || item.page || item.source)}|${normalise(item.title)}`,
      page: item.page, pageUrl: item.source, heading: item.heading, courseTitle: item.courseTitle, role: item.role,
      title: tidyTitle(item.title), text: item.title, kind: item.kind, dueAt: item.dueAt, ...carried(item),
    }, now, changes, config);
  }
  return changes;
}

function ingestChildsMath(board, items, config, now = new Date()) {
  const changes = [];
  for (const item of items) {
    save(board, {
      source: 'childsmath', sourceKey: `childsmath:${normalise(item.page || item.source)}|${normalise(item.title)}`,
      page: item.page, pageUrl: item.source, heading: item.heading,
      title: tidyTitle(item.title), text: item.title, kind: item.kind, dueAt: item.dueAt, ...carried(item),
    }, now, changes, config);
  }
  return changes;
}

module.exports = { ingestAvenue, ingestChildsMath, courseForChildsMath, ingestLoncapa, courseForLoncapa };
