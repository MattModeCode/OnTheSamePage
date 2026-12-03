'use strict';

const { similar } = require('../calendar.cjs');

const SAME_DEADLINE_WINDOW_MS = 36 * 60 * 60 * 1000;

// A card typed in without a course can still be the same deadline as one that has a course.
const sameCourse = (a, b) => !a || !b || a.toLowerCase() === b.toLowerCase();

// True when two cards or items describe one deadline: a compatible course, close in time, alike in title.
function sameDeadline(a, b) {
  if (!a.dueAt || !b.dueAt || !sameCourse(a.course, b.course)) return false;
  if (Math.abs(Date.parse(a.dueAt) - Date.parse(b.dueAt)) > SAME_DEADLINE_WINDOW_MS) return false;
  return similar(a.title, b.title, [a.course, b.course].filter(Boolean));
}

// A card on the board for the same deadline, open or finished: a deadline the user already ticked off
// must not come back as a new card. `exceptId` lets a card be compared against the rest of the board.
function findSameDeadline(board, item, exceptId = null) {
  return board.list().find((card) => card.id !== exceptId && card.status !== 'archived' && sameDeadline(card, item)) || null;
}

module.exports = { findSameDeadline, sameDeadline, SAME_DEADLINE_WINDOW_MS };
