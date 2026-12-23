'use strict';

const { sameTicket } = require('../ai/ticket.cjs');
const { sameDeadline } = require('./match.cjs');
const { cardIdFor } = require('./card-id.cjs');

// The source that knows the deadline best keeps the card.
const SOURCE_RANK = Object.freeze({ avenue: 3, childsmath: 3, loncapa: 3, ai: 2, manual: 1 });
const rank = (card) => SOURCE_RANK[card.source] ?? 0;

// Which card survives a merge: the better source, then the card whose id is the deterministic id of its key,
// then the smaller id. Only replicated data decides, so every linked computer keeps the same card.
// The survivor takes over the other's calendar link locally (see absorb).
const isDeterministic = (card) => card.id === cardIdFor(card.sourceKey);
function betterCard(a, b) {
  return rank(b) - rank(a) || Number(isDeterministic(b)) - Number(isDeterministic(a)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

// Groups cards that describe one deadline. Each card is compared with the group's first card, so a
// chain of near-matches cannot pull unrelated deadlines together.
function findDuplicateGroups(cards) {
  const groups = [];
  for (const card of [...cards].filter((c) => c.dueAt && c.status !== 'archived').sort(betterCard)) {
    // Manual tickets are distinct unless their title, course and due time all match.
    const group = groups.find(([first]) => {
      if (first.source === 'manual' && card.source === 'manual') return sameTicket(first, card);
      return sameDeadline(first, card);
    });
    if (group) group.push(card); else groups.push([card]);
  }
  return groups.filter((group) => group.length > 1);
}

// Folds duplicates into one card each. A finished copy does not finish the survivor: the two may not
// be the same work after all, and a wrongly finished card drops out of sight. The extra cards are archived rather than deleted, because their source keys must stay
// known or the next sync would bring them straight back.
function mergeDuplicates(board) {
  const merged = [];
  for (const [keeper, ...extras] of findDuplicateGroups(board.list())) {
    for (const extra of extras) {
      const held = board.get(keeper.id).calendarEventId;
      if (!board.absorb(keeper.id, extra.id)) continue;
      // The extra's event is left behind when the keeper already has its own: it would show twice.
      const orphanedEventId = held && extra.calendarEventId && extra.calendarEventId !== held ? extra.calendarEventId : null;
      merged.push({ kept: keeper, dropped: extra, orphanedEventId });
    }
  }
  return merged;
}

module.exports = { mergeDuplicates, findDuplicateGroups };
