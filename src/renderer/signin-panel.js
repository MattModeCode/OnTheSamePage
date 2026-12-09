'use strict';

// Sign-in panel: the site's own sign-in pages, drawn in the app's theme. Contract: docs/signin-contract.md.
// STUB. The sign-in task replaces this file. Until then it finishes at once so callers can be built against it.
(() => {
  function mount(container, { site, onDone = () => {}, onCancel = () => {} } = {}) {
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = `Sign-in panel for ${site} is not built yet.`;
    container.replaceChildren(note);
    return Object.freeze({ destroy() { container.replaceChildren(); }, cancel() { onCancel(); }, finish() { onDone({ site }); } });
  }
  window.signinPanel = Object.freeze({ mount });
})();
