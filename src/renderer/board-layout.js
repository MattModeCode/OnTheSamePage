'use strict';

// The board's hand-made layout: which open tickets were moved to the other lane, and the order inside each lane.
// Kept per device. Pure functions only; every change returns a new layout.
(() => {
  const LANES = Object.freeze(['next7', 'later']);
  const EMPTY = Object.freeze({ pins: {}, order: { next7: [], later: [] } });

  const dueOf = (card) => Date.parse(card.dueAt) || Infinity;
  const byDue = (a, b) => dueOf(a) - dueOf(b);

  function parse(text) {
    try {
      const value = JSON.parse(text);
      const pins = Object.fromEntries(Object.entries(value?.pins || {}).filter(([, lane]) => LANES.includes(lane)));
      const order = Object.fromEntries(LANES.map((lane) => [lane, (Array.isArray(value?.order?.[lane]) ? value.order[lane] : []).filter((id) => typeof id === 'string')]));
      return { pins, order };
    } catch { return EMPTY; }
  }

  // An overdue ticket stays in the first lane whatever its pin, so nothing slips out of sight.
  function laneFor(card, layout, nowMs) {
    if (card.status !== 'todo') return card.lane;
    const pin = layout.pins[card.id];
    if (!pin) return card.lane;
    return pin === 'later' && dueOf(card) < nowMs ? 'next7' : pin;
  }

  // Due order, then the slots held by hand-placed tickets are refilled in their saved order.
  // A ticket the layout has never seen lands by its due date.
  function sortLane(cards, saved) {
    const rank = new Map(saved.map((id, index) => [id, index]));
    const sorted = [...cards].sort(byDue);
    const placed = sorted.filter((card) => rank.has(card.id)).sort((a, b) => rank.get(a.id) - rank.get(b.id));
    let next = 0;
    return sorted.map((card) => (rank.has(card.id) ? placed[next++] : card));
  }

  function arrange(cards, layout, nowMs = Date.now()) {
    const lanes = { next7: [], later: [] };
    for (const card of cards) {
      if (card.status !== 'todo') continue;
      lanes[laneFor(card, layout, nowMs)]?.push(card);
    }
    return { next7: sortLane(lanes.next7, layout.order.next7), later: sortLane(lanes.later, layout.order.later) };
  }

  // Moves one ticket. beforeId and afterId are its visible neighbours at the drop, so a drop under a
  // course filter still lands in the right place among the tickets the filter hides.
  function move(layout, cards, cardId, lane, beforeId, afterId, nowMs = Date.now()) {
    const card = cards.find((item) => item.id === cardId);
    if (!card || card.status !== 'todo' || !LANES.includes(lane)) return layout;
    const lanes = arrange(cards, layout, nowMs);
    const ids = lanes[lane].map((item) => item.id).filter((id) => id !== cardId);
    const before = ids.indexOf(beforeId);
    const after = ids.indexOf(afterId);
    const at = before >= 0 ? before : after >= 0 ? after + 1 : ids.length;
    const order = { ...layout.order, [lane]: [...ids.slice(0, at), cardId, ...ids.slice(at)] };
    for (const other of LANES) if (other !== lane) order[other] = lanes[other].map((item) => item.id).filter((id) => id !== cardId);
    const { [cardId]: _dropped, ...pins } = layout.pins;
    return prune({ pins: lane === card.lane ? pins : { ...pins, [cardId]: lane }, order }, cards);
  }

  // Forgets tickets that are gone or finished.
  function prune(layout, cards) {
    const open = new Set(cards.filter((card) => card.status === 'todo').map((card) => card.id));
    return {
      pins: Object.fromEntries(Object.entries(layout.pins).filter(([id]) => open.has(id))),
      order: Object.fromEntries(LANES.map((lane) => [lane, layout.order[lane].filter((id) => open.has(id))])),
    };
  }

  const boardLayout = Object.freeze({ LANES, EMPTY, parse, laneFor, arrange, move, prune });
  if (typeof module === 'object' && module.exports) module.exports = boardLayout;
  else window.boardLayout = boardLayout;
})();
