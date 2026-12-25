'use strict';

// Stands in for node:crypto in the iPhone bundle (see scripts/build-core.cjs).
const { native } = globalThis;

module.exports = {
  randomUUID: () => native.randomId(),
  createHash: () => ({ update: (text) => ({ digest: () => native.sha256(text) }) }),
};
