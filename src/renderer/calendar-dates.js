'use strict';

// Work in local calendar days. A day can be 23 or 25 hours when the clocks change.
(() => {
  function key(date) {
    if (!Number.isFinite(date.getTime())) return '';
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((part, i) => String(part).padStart(i ? 2 : 4, '0')).join('-');
  }

  function noon(date, day, month = date.getMonth()) {
    const result = new Date(date);
    result.setHours(12, 0, 0, 0);
    result.setFullYear(date.getFullYear(), month, day);
    return result;
  }

  const days = (start, count) => Array.from({ length: count }, (_, i) => noon(start, start.getDate() + i));
  const mondayOffset = (date) => (date.getDay() + 6) % 7;

  function week(date) {
    return days(noon(date, date.getDate() - mondayOffset(date)), 7);
  }

  function month(date) {
    const lead = mondayOffset(noon(date, 1));
    const length = noon(date, 0, date.getMonth() + 1).getDate();
    return days(noon(date, 1 - lead), Math.ceil((lead + length) / 7) * 7);
  }

  function move(date, view, delta) {
    if (view === 'week') return noon(date, date.getDate() + 7 * delta);
    const target = date.getMonth() + (view === 'year' ? 12 : 1) * delta;
    const last = noon(date, 0, target + 1).getDate();
    return noon(date, Math.min(last, date.getDate()), target);
  }

  // The last day a limit of this many months shows.
  const horizon = (months, now = new Date()) => move(now, 'month', months);

  // Open work due after that day. No limit, undated and finished work are never beyond it.
  function beyond(card, months, now = new Date()) {
    return months > 0 && card.status === 'todo' && Boolean(card.dueAt) && key(new Date(card.dueAt)) > key(horizon(months, now));
  }

  function group(cards) {
    const groups = new Map();
    for (const card of cards) {
      const day = card.dueAt ? key(new Date(card.dueAt)) : '';
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day).push(card);
    }
    for (const [day, items] of groups) {
      if (day) items.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
    }
    return groups;
  }

  const calendarDates = Object.freeze({ key, days, week, month, move, horizon, beyond, group });
  if (typeof module === 'object' && module.exports) module.exports = calendarDates;
  else window.calendarDates = calendarDates;
})();
