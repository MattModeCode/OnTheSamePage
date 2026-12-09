'use strict';

(() => {
  const DELAY = 120;
  const active = new WeakMap();

  // Finish before painting the result. Starting again cancels the previous
  // presentation; an older finish callback cannot clear a newer wait.
  function begin(region, { placeholder, label = 'Loading' } = {}) {
    cancel(region);
    region.setAttribute('aria-busy', 'true');
    const status = region.ownerDocument.createElement('span');
    status.className = 'visually-hidden';
    status.textContent = label;
    region.append(status);
    let skeleton;
    const timer = setTimeout(() => {
      region.classList.add('is-loading');
      skeleton = placeholder?.();
      if (skeleton) {
        skeleton.setAttribute('aria-hidden', 'true');
        region.append(skeleton);
      }
    }, DELAY);
    function finish() {
      if (active.get(region) !== finish) return;
      clearTimeout(timer);
      skeleton?.remove();
      status.remove();
      region.classList.remove('is-loading');
      region.removeAttribute('aria-busy');
      active.delete(region);
    }
    active.set(region, finish);
    return finish;
  }

  function cancel(region) { active.get(region)?.(); }

  async function during(region, work, options) {
    const finish = begin(region, options);
    try { return await work(); }
    finally { finish(); }
  }

  function enter(nodes, className = 'up') {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    nodes.forEach((node, index) => {
      if (node.classList.contains(className)) return;
      node.classList.add(className);
      if (className === 'up' || className === 'board-entry-up') node.style.setProperty('--i', String(Math.min(index, 4)));
      function finish(event) {
        if (event.target !== node) return;
        node.classList.remove(className);
        node.removeEventListener('animationend', finish);
        node.removeEventListener('animationcancel', finish);
      }
      node.addEventListener('animationend', finish);
      node.addEventListener('animationcancel', finish);
    });
  }

  const loading = { begin, cancel, during, enter };
  if (typeof module === 'object' && module.exports) module.exports = loading;
  else window.loading = loading;
})();
