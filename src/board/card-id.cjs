'use strict';

const crypto = require('node:crypto');

// The same deadline gets the same card id on every computer: the first 32 hex characters of the
// source key's SHA-256, laid out as a UUID (8-4-4-4-12).
function cardIdFor(sourceKey) {
  const hex = crypto.createHash('sha256').update(String(sourceKey)).digest('hex').slice(0, 32);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

module.exports = { cardIdFor };
