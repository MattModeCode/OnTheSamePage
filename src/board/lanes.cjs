'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;
const NEXT_DAYS = 7;
const ARCHIVE_AFTER_DAYS = 14;

const LANES = Object.freeze([
  { id: 'next7', title: 'Next 7 days' },
  { id: 'later', title: 'Later' },
  { id: 'done', title: 'Done' },
  { id: 'archive', title: 'Archive' },
]);

// Overdue and undated open cards stay in the first lane, so nothing slips out of sight.
function laneOf(card, now = new Date()) {
  if (card.status === 'archived') return 'archive';
  if (card.status === 'done') return 'done';
  if (!card.dueAt) return 'next7';
  return Date.parse(card.dueAt) - now.getTime() <= NEXT_DAYS * DAY_MS ? 'next7' : 'later';
}

module.exports = { LANES, DAY_MS, NEXT_DAYS, ARCHIVE_AFTER_DAYS, laneOf };
