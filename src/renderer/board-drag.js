'use strict';

// Pointer dragging for board tickets. The ticket stays in its list as the landing slot while a copy
// follows the pointer; neighbours slide aside. The caller saves the result; this file only moves nodes.
(() => {
  const THRESHOLD = 5;
  const EDGE = 56;
  const SCROLL_STEP = 16;
  const LAND_MS = 260;
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const tickets = (list) => [...list.children].filter((node) => node.matches('.ticket[data-card-id]'));
  const nextTicket = (node) => { let next = node.nextElementSibling; while (next && !next.matches('.ticket')) next = next.nextElementSibling; return next; };
  const prevTicket = (node) => { let prev = node.previousElementSibling; while (prev && !prev.matches('.ticket')) prev = prev.previousElementSibling; return prev; };
  const idOf = (node) => node?.dataset.cardId ?? null;

  // Slides tickets from where they were to where a DOM change put them.
  function flip(lists, change) {
    if (reduced()) { change(); return; }
    const nodes = lists.flatMap(tickets);
    const before = new Map(nodes.map((node) => [node, node.getBoundingClientRect()]));
    change();
    for (const node of nodes) {
      const from = before.get(node);
      const to = node.getBoundingClientRect();
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (!dx && !dy) continue;
      node.style.transition = 'none';
      node.style.transform = `translate(${dx}px, ${dy}px)`;
      node.getBoundingClientRect();
      node.style.transition = '';
      node.style.transform = '';
    }
  }

  function attach({ lists, scroller, onDrop, onEnd }) {
    let pending = null;
    let drag = null;
    let busy = false;

    const listAt = (x) => lists.find((list) => {
      const rect = list.closest('.column').getBoundingClientRect();
      return x >= rect.left && x <= rect.right;
    });

    function place() {
      const list = listAt(drag.x) || drag.slot.parentNode;
      const others = tickets(list).filter((node) => node !== drag.slot);
      const target = others.find((node) => {
        const rect = node.getBoundingClientRect();
        return drag.y < rect.top + rect.height / 2;
      }) ?? null;
      if (drag.slot.parentNode === list && nextTicket(drag.slot) === target) return;
      flip(lists, () => list.insertBefore(drag.slot, target ?? null));
      lists.forEach((each) => each.closest('.column').classList.toggle('drop-target', each === list));
    }

    function follow() {
      drag.ghost.style.transform = `translate(${drag.x - drag.offsetX}px, ${drag.y - drag.offsetY}px) rotate(1.5deg) scale(1.03)`;
    }

    function autoScroll() {
      if (!drag) return;
      const rect = scroller.getBoundingClientRect();
      const step = drag.y < rect.top + EDGE ? -SCROLL_STEP : drag.y > rect.bottom - EDGE ? SCROLL_STEP : 0;
      if (step) { scroller.scrollBy(0, step); place(); }
      drag.frame = requestAnimationFrame(autoScroll);
    }

    function start(event) {
      const { card } = pending;
      const rect = card.getBoundingClientRect();
      const ghost = card.cloneNode(true);
      ghost.classList.add('drag-ghost');
      ghost.removeAttribute('data-card-id');
      ghost.removeAttribute('tabindex');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      ghost.style.width = `${rect.width}px`;
      ghost.style.height = `${rect.height}px`;
      document.body.append(ghost);
      drag = {
        slot: card, ghost, x: event.clientX, y: event.clientY,
        offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top,
        home: { list: card.parentNode, next: card.nextSibling },
      };
      busy = true;
      // Keeps the drag alive when the pointer leaves the window; the bubbling listeners still work without it.
      try { scroller.setPointerCapture(pending.pointerId); } catch { /* pointer already released */ }
      card.classList.add('drag-slot');
      card.closest('.column').classList.add('drop-target');
      document.body.classList.add('is-dragging');
      follow();
      drag.frame = requestAnimationFrame(autoScroll);
    }

    function land(cancelled) {
      const { slot, ghost, home } = drag;
      cancelAnimationFrame(drag.frame);
      if (cancelled) flip(lists, () => home.list.insertBefore(slot, home.next));
      lists.forEach((list) => list.closest('.column').classList.remove('drop-target'));
      document.body.classList.remove('is-dragging');
      const to = slot.getBoundingClientRect();
      ghost.classList.add('drag-landing');
      ghost.style.transform = `translate(${to.left}px, ${to.top}px)`;
      const moved = !cancelled && (slot.parentNode !== home.list || slot.nextSibling !== home.next);
      const lane = slot.parentNode;
      drag = null;
      setTimeout(() => {
        ghost.remove();
        slot.classList.remove('drag-slot');
        busy = false;
        if (moved) onDrop(idOf(slot), lane, idOf(nextTicket(slot)), idOf(prevTicket(slot)));
        else onEnd();
      }, reduced() ? 0 : LAND_MS);
    }

    function release({ idle = false } = {}) {
      window.removeEventListener('pointermove', moveHandler);
      window.removeEventListener('pointerup', upHandler);
      window.removeEventListener('pointercancel', cancelHandler);
      if (pending && scroller.hasPointerCapture(pending.pointerId)) scroller.releasePointerCapture(pending.pointerId);
      pending = null;
      if (idle) onEnd();
    }

    function moveHandler(event) {
      if (event.pointerId !== pending?.pointerId) return;
      // The button came up somewhere this window never heard about: end the press instead of dragging.
      if (event.buttons === 0) { cancelHandler(event); return; }
      if (!drag) {
        if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < THRESHOLD) return;
        start(event);
      }
      drag.x = event.clientX;
      drag.y = event.clientY;
      follow();
      place();
    }

    function upHandler(event) {
      if (event.pointerId !== pending?.pointerId) return;
      const dragged = Boolean(drag);
      release({ idle: !dragged });
      if (!dragged) return;
      // The click that follows a drag must not tick the card off; if none comes, stop waiting for it.
      const swallow = (click) => { click.stopPropagation(); click.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
      land(false);
    }

    function cancelHandler(event) {
      if (event.pointerId !== pending?.pointerId) return;
      const dragged = Boolean(drag);
      release({ idle: !dragged });
      if (dragged) land(true);
    }

    function downHandler(event) {
      if (busy || pending || event.button !== 0 || event.target.closest('button, a, input, select, textarea, label')) return;
      const card = event.target.closest('.ticket[data-card-id]:not(.finished)');
      if (!card || !lists.includes(card.parentNode)) return;
      pending = { card, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      window.addEventListener('pointermove', moveHandler);
      window.addEventListener('pointerup', upHandler);
      window.addEventListener('pointercancel', cancelHandler);
    }

    lists.forEach((list) => list.addEventListener('pointerdown', downHandler));
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !drag) return;
      event.preventDefault();
      release();
      land(true);
    });

    return { active: () => busy || Boolean(pending) };
  }

  window.boardDrag = Object.freeze({ attach });
})();
