'use strict';

(() => {
  const stops = [
    {
      selectors: ['[data-view="board"] > .page-head'],
      title: 'Your wall',
      description: 'Next 7 days, Later and Notices. Whatever is due soonest sits on the left.',
    },
    {
      selectors: ['[data-view="board"] .column .ticket', '#board > .column', '#done-view > .column'],
      title: 'Colour means time',
      description: 'Grey is over a week out, yellow is 3 to 7 days, orange is under 3, red is under 24 hours. The pill always says it in words.',
    },
    {
      selectors: ['#add-menu-button', '#add-toggle'],
      title: 'Add a ticket',
      description: 'Describe it and let AI sort out the details, or fill it in yourself.',
      below: true,
    },
    {
      selectors: ['.rail-nav button[data-page="activity"]'],
      activity: true,
      title: 'Activity',
      description: 'Every sync and sign-in request is logged here. A red dot means something needs you.',
    },
    {
      selectors: ['.rail-nav button[data-page="settings"]'],
      title: 'Settings',
      description: 'Add or reconnect courses, tune reminders, and replay this tour any time.',
    },
  ];

  function resolveStops(findVisible, activityEnabled = false) {
    return stops.flatMap((stop, order) => {
      if (stop.activity && !activityEnabled) return [];
      for (const selector of stop.selectors) {
        const target = findVisible(selector);
        if (target) return [{ ...stop, order, target }];
      }
      return [];
    });
  }

  function placePopover(target, panel, viewport, below = false) {
    const margin = 12;
    const gap = 16;
    const clamp = (value, max) => Math.max(margin, Math.min(value, max - margin));
    const alignedLeft = below ? target.right - panel.width : target.left;
    const right = [target.right + gap, target.top];
    const bottom = [alignedLeft, target.bottom + gap];
    const candidates = [
      ...(below ? [bottom, right] : [right, bottom]),
      [target.left - panel.width - gap, target.top],
      [alignedLeft, target.top - panel.height - gap],
    ];

    let placement;
    let leastOverlap = Infinity;
    for (const [x, y] of candidates) {
      const left = clamp(x, viewport.width - panel.width);
      const top = clamp(y, viewport.height - panel.height);
      const overlapWidth = Math.max(0, Math.min(left + panel.width, target.right) - Math.max(left, target.left));
      const overlapHeight = Math.max(0, Math.min(top + panel.height, target.bottom) - Math.max(top, target.top));
      const overlap = overlapWidth * overlapHeight;
      if (overlap < leastOverlap) {
        placement = { left, top };
        leastOverlap = overlap;
      }
      if (overlap === 0) break;
    }
    return placement;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { resolveStops, placePopover };
    return;
  }

  const { el, icon } = window.tickets;
  let active;
  let savingOffer = false;
  let completion;

  function button(className, label) {
    const control = el('button', className, label);
    control.type = 'button';
    return control;
  }

  function modal(className, label, returnFocus = document.activeElement) {
    const dialog = el('dialog', className);
    dialog.setAttribute('aria-labelledby', label);
    const events = new AbortController();
    const { signal } = events;
    const session = {
      dialog,
      signal,
      end() {
        if (active !== session) return;
        active = undefined;
        events.abort();
        dialog.remove();
        const destination = returnFocus !== document.body && returnFocus?.checkVisibility({ visibilityProperty: true })
          ? returnFocus
          : document.querySelector('.rail-nav [aria-current="page"]');
        destination?.focus({ preventScroll: true });
      },
    };
    active = session;
    dialog.addEventListener('close', session.end, { signal });
    dialog.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      const controls = [...dialog.querySelectorAll('button:not([hidden])')];
      const index = controls.indexOf(document.activeElement);
      const next = index + (event.shiftKey ? -1 : 1);
      event.preventDefault();
      controls[(next + controls.length) % controls.length]?.focus();
    }, { signal });
    return session;
  }

  function protect(action) {
    return (...args) => {
      try {
        action(...args);
      } catch (error) {
        active?.end();
        console.error('The tour closed after an error.', error);
      }
    };
  }

  function previewTicket(course, title, due, tone, stagger) {
    const ticket = el('div', 'tour-preview-ticket up');
    ticket.style.setProperty('--i', stagger);
    ticket.append(
      el('span', 'tour-preview-course', course),
      el('strong', '', title),
      el('span', `tour-preview-due tour-preview-due-${tone}`, due),
    );
    return ticket;
  }

  function showCompletion() {
    completion?.remove();
    const notice = el('div', 'tour-completion up');
    notice.popover = 'auto';
    const message = el('span', '', 'You can replay the tour in Settings.');
    message.setAttribute('role', 'status');
    const replay = button('text-button', 'Replay');
    replay.addEventListener('click', run);
    notice.addEventListener('toggle', (event) => {
      if (event.newState === 'closed') {
        notice.remove();
        if (completion === notice) completion = undefined;
      }
    });
    notice.append(message, replay);
    document.body.append(notice);
    completion = notice;
    try {
      notice.showPopover();
    } catch (error) {
      notice.remove();
      completion = undefined;
      throw error;
    }
  }

  function offer() {
    if (active || savingOffer || state.settings?.tourState !== 'unseen') return;
    completion?.hidePopover();

    const { dialog, signal, end } = modal('tour-offer pop', 'tour-offer-title');
    const finish = protect((takeTour) => {
      end();
      savingOffer = true;
      report(Promise.resolve()
        .then(() => applySettings({ tourState: takeTour ? 'done' : 'skipped' }))
        .finally(() => { savingOffer = false; }));
      if (takeTour) start();
      else showCompletion();
    });

    const close = button('icon-button tour-offer-close');
    close.setAttribute('aria-label', 'Close');
    close.append(icon('close'));
    const takeTour = button('ink-button tour-primary', 'Take the tour');
    const notNow = button('text-button tour-text', 'Not now');
    takeTour.autofocus = true;
    close.addEventListener('click', () => finish(false), { signal });
    notNow.addEventListener('click', () => finish(false), { signal });
    takeTour.addEventListener('click', () => finish(true), { signal });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    }, { signal });

    const hero = el('div', 'tour-preview');
    hero.setAttribute('aria-hidden', 'true');
    const tickets = el('div', 'tour-preview-stack');
    tickets.append(
      previewTicket('PHYSICS 1D03', 'Homework set 6', 'Tomorrow 9:00 AM', 'red', 2),
      previewTicket('MATH 1ZC3', 'Quiz 4', 'Friday 11:59 PM', 'yellow', 4),
    );
    hero.append(tickets);
    const title = el('h2', '', 'Welcome to OnTheSamePage');
    title.id = 'tour-offer-title';
    const description = el('p', '', 'Take a 40-second tour of the board, or start on your own. You can replay it any time from Settings.');
    description.id = 'tour-offer-description';
    dialog.setAttribute('aria-describedby', description.id);
    const actions = el('div', 'tour-offer-actions');
    actions.append(takeTour, notNow);
    const content = el('div', 'tour-offer-content');
    content.append(title, description, actions);
    dialog.append(close, hero, content);
    document.body.append(dialog);
    dialog.showModal();
  }

  function findVisible(selector) {
    return [...document.querySelectorAll(selector)].find((target) =>
      target.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      target.offsetWidth > 0 && target.offsetHeight > 0);
  }

  function setPosition(element, values) {
    for (const [property, value] of Object.entries(values)) {
      element.style.setProperty(`--tour-${property}`, `${value}px`);
    }
  }

  function start() {
    active?.end();
    completion?.hidePopover();
    showPage('board', { animate: false });
    if (!resolveStops(findVisible, ACTIVITY_ENABLED).length) return;

    const { dialog, signal, end } = modal('tour-coach', 'tour-step-title');
    const spotlight = el('div', 'tour-spotlight');
    spotlight.setAttribute('aria-hidden', 'true');
    const popover = el('div', 'tour-popover up');
    const count = el('span', 'tour-step-count');
    const skip = button('text-button tour-text', 'Skip');
    skip.setAttribute('aria-label', 'Skip tour. Escape also closes it.');
    const escape = el('kbd', 'tour-key', 'Esc');
    escape.setAttribute('aria-hidden', 'true');
    skip.append(escape);
    const heading = el('div', 'tour-coach-row');
    heading.append(count, skip);
    const title = el('h2', 'tour-step-title');
    title.id = 'tour-step-title';
    const description = el('p', 'tour-step-description');
    description.id = 'tour-step-description';
    dialog.setAttribute('aria-describedby', description.id);
    const announcement = el('div', 'visually-hidden');
    announcement.setAttribute('role', 'status');
    const progress = el('div', 'tour-progress');
    progress.setAttribute('aria-hidden', 'true');
    const back = button('text-button tour-text', 'Back');
    const next = button('ink-button tour-primary', 'Next');
    next.autofocus = true;
    const actions = el('div', 'tour-step-actions');
    actions.append(back, next);
    const footer = el('div', 'tour-coach-row tour-coach-footer');
    footer.append(progress, actions);
    popover.append(heading, title, description, footer);
    dialog.append(spotlight, popover, announcement);

    const finish = protect(() => {
      end();
      showCompletion();
    });
    let current;
    const update = protect((direction = 0) => {
      if (state.page !== 'board') return end();
      const available = resolveStops(findVisible, ACTIVITY_ENABLED);
      let stop = available[0];
      if (current && direction > 0) stop = available.find(({ order }) => order > current.order);
      if (current && direction < 0) {
        stop = available.findLast(({ order }) => order < current.order) ??
          available.find(({ order }) => order === current.order);
      }
      if (current && direction === 0) stop = available.find(({ order }) => order >= current.order);
      if (!stop) return direction > 0 ? finish() : end();

      const index = available.indexOf(stop);
      const changed = current?.order !== stop.order;
      if (changed) stop.target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      const stepLabel = `Step ${index + 1} of ${available.length}`;
      if (changed || count.textContent !== stepLabel) {
        count.textContent = stepLabel;
        title.textContent = stop.title;
        description.textContent = stop.description;
        announcement.textContent = `${stepLabel}. ${stop.title}. ${stop.description}`;
      }
      if (index === 0 && document.activeElement === back) next.focus();
      back.hidden = index === 0;
      next.textContent = index === available.length - 1 ? 'Done' : 'Next';
      if (progress.childElementCount !== available.length) {
        progress.replaceChildren(...available.map(() => el('i')));
      }
      [...progress.children].forEach((dot, position) => {
        dot.classList.toggle('visited', position <= index);
        dot.classList.toggle('current', position === index);
      });

      const viewport = { width: dialog.clientWidth, height: dialog.clientHeight };
      const rect = stop.target.getBoundingClientRect();
      const offsetTop = dialog.getBoundingClientRect().top;
      const hole = {
        left: Math.max(0, rect.left - 4),
        top: Math.max(0, rect.top - offsetTop - 4),
        right: Math.min(viewport.width, rect.right + 4),
        bottom: Math.min(viewport.height, rect.bottom - offsetTop + 4),
      };
      if (hole.right <= hole.left || hole.bottom <= hole.top) return end();
      setPosition(spotlight, {
        left: hole.left, top: hole.top, width: hole.right - hole.left, height: hole.bottom - hole.top,
      });
      setPosition(popover, placePopover(hole, {
        width: popover.offsetWidth, height: popover.offsetHeight,
      }, viewport, stop.below));
      current = stop;
    });

    skip.addEventListener('click', finish, { signal });
    back.addEventListener('click', () => update(-1), { signal });
    next.addEventListener('click', () => update(1), { signal });
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish();
    }, { signal });
    dialog.addEventListener('keydown', (event) => {
      const direction = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
      if (!direction) return;
      event.preventDefault();
      // The last step is dismissed by Done, Skip or Escape.
      if (direction === 1 && next.textContent === 'Done') return;
      update(direction);
    }, { signal });

    document.body.append(dialog);
    dialog.showModal();
    update();
    if (signal.aborted) return;
    const reposition = () => update();
    window.addEventListener('resize', reposition, { signal });
    window.addEventListener('scroll', reposition, { capture: true, signal });
    const observer = new MutationObserver(reposition);
    const app = document.querySelector('.app');
    if (app) observer.observe(app, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['hidden', 'class', 'style'],
    });
    signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  }

  const run = protect(start);
  window.tour = Object.freeze({ offer: protect(offer), start: run, replay: run });
})();
