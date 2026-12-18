'use strict';

// A ticket represents the start on every calendar. Add elapsed time even across midnight or DST.
const EVENT_MINUTES = 30;
function eventTimes(dueAt) {
  const start = new Date(dueAt);
  const end = new Date(start.getTime() + EVENT_MINUTES * 60_000);
  return { start: start.toISOString(), end: end.toISOString() };
}

module.exports = { eventTimes, EVENT_MINUTES };
