'use strict';

// Tour: the opt-in dialog and the coach marks. Contract: docs/revamp-contracts.md.
// STUB. The tour task replaces this file.
(() => {
  window.tour = Object.freeze({
    offer() { return Promise.resolve(); }, // shows the opt-in dialog when settings.tourState is 'unseen'
    start() { return Promise.resolve(); }, // runs the coach marks now
    replay() { return Promise.resolve(); }, // same as start(); used by Settings
  });
})();
