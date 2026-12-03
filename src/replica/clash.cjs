'use strict';

const { cardIdFor } = require('../board/card-id.cjs');

// Two cards with one source key can exist when two computers each created the deadline before they met.
// Every computer picks the same survivor: the card whose id is the key's deterministic id, otherwise
// the smaller id. Returns the winning id.
function winnerId(sourceKey, idA, idB) {
  const deterministic = cardIdFor(sourceKey);
  if (idA === deterministic) return idA;
  if (idB === deterministic) return idB;
  return idA < idB ? idA : idB;
}

module.exports = { winnerId };
