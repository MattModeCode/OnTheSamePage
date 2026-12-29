'use strict';

const api = window.ots;
const loading = window.loading;
const { el, icon, textButton } = window.tickets;
const $ = (id) => document.getElementById(id);
const ACTIVITY_ENABLED = false;
const PAGES = ['board', 'calendar', 'settings', ...(ACTIVITY_ENABLED ? ['activity'] : [])];
const SYNC_TICK_MS = 30_000;
const state = {
  page: 'board', settings: null, sites: [], cards: [], notices: [], courses: [], events: [],
  cloudConnectors: [],
  section: 'connectors',
  course: '', showDone: false, showFar: false,
  link: { enabled: false, hasToken: false, state: 'off', lastError: '', peers: [] },
};

function toast(message, kind = 'info') {
  const element = $('toast');
  element.textContent = message;
  element.className = `toast${kind === 'error' ? ' error' : ''}`;
  element.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { element.hidden = true; }, 3200);
}

function remembered(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function remember(key, value) {
  try { localStorage.setItem(key, value); } catch { /* not remembered, still works */ }
}

const report = (promise) => promise.catch((error) => toast(error.message, 'error'));

// ---- Sign-in and last sync ----

const AUTH_LABELS = {
  'signed-in': 'Signed in', 'signed-out': 'Signed out', unknown: 'Not checked yet', 'signing-in': 'Signing in',
  'waiting-mfa': 'Approve on your phone', blocked: 'Signed out', disabled: 'Off',
};
const needsAttention = (site) => ['blocked', 'waiting-mfa'].includes(site.auth?.state) || site.auth?.actionRequired === true;
const siteTitle = (id) => state.sites.find((site) => site.id === id)?.title || id;
const trimStop = (text) => String(text || '').replace(/\.$/, '');

function ago(ms) {
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

function renderLastSync() {
  // A time older than a year is a placeholder, not a sync.
  const floor = Date.now() - 365 * 24 * 60 * 60 * 1000;
  const times = state.sites.map((site) => site.health?.lastOkAt).filter((time) => time > floor);
  const last = times.length ? Math.max(...times) : 0;
  $('activity-last').textContent = last ? `Last checked ${ago(last)}` : '';
}

function bannerRow(text, actions = []) {
  const row = el('div', 'review-row');
  row.append(el('span', 'banner-text', text), ...actions);
  return row;
}

// The number is also in the row's text, so the large chip is for the eye only.
function mfaChip(number) {
  const chip = el('span', 'mfa-number', number);
  chip.setAttribute('aria-hidden', 'true');
  return chip;
}

function passwordPauseMessage(site) {
  const reason = site.auth.detail?.split('Automatic sign-in is paused.')[0].trim();
  return `Automatic sign-in paused. ${reason || 'The saved password could not be verified.'}`;
}

function signInRow(site) {
  const { mfaNumber, state: authState } = site.auth;
  if (authState === 'waiting-mfa') {
    const show = textButton('Show sign-in', 'ink-button small', () => report(api.showSignIn(site.id)));
    const row = bannerRow(`Approve ${site.title} sign-in on your phone${mfaNumber ? ` with number ${mfaNumber}` : ''}.`, [show]);
    if (mfaNumber) row.prepend(mfaChip(mfaNumber));
    return row;
  }
  if (site.auth.passwordPaused) {
    const update = textButton('Update password', 'ink-button small', () => report(updateSchoolPassword(site.id)));
    update.setAttribute('aria-label', `Update password for ${site.title}`);
    update.setAttribute('aria-haspopup', 'dialog');
    return bannerRow(`${site.title} · ${passwordPauseMessage(site)}`, [update]);
  }
  const signIn = textButton('Sign in', 'ink-button small', async () => {
    signIn.disabled = true;
    try {
      await connectSchoolInteractively(site.id, true);
    } catch (error) { toast(error.message, 'error'); }
    finally { signIn.disabled = false; }
  });
  signIn.setAttribute('aria-label', `Sign in to ${site.title}`);
  return bannerRow(`Sign in to ${site.title} to resume syncing.`, [signIn]);
}

function peerRows() {
  return state.link.peers.flatMap((peer) => {
    const rows = [];
    if (peer.banner) {
      const number = peer.banner.mfaNumber ? `: ${peer.banner.mfaNumber}` : '';
      const row = bannerRow(`${siteTitle(peer.banner.site)}: Approve sign-in on your phone${number} (from ${peer.name}).`);
      if (peer.banner.mfaNumber) row.prepend(mfaChip(peer.banner.mfaNumber));
      rows.push(row);
    }
    for (const [site, entry] of Object.entries(peer.sites || {})) {
      if (peer.banner?.site === site) continue;
      if (!(entry.auth === 'blocked' || (entry.auth === 'signed-out' && entry.lastError))) continue;
      const signIn = textButton('Sign in', 'ink-button small', () => report(api.signIn(site, peer.deviceId).then(() => toast(`Asked ${peer.name} to sign in`))));
      signIn.setAttribute('aria-label', `Sign in to ${siteTitle(site)} on ${peer.name}`);
      rows.push(bannerRow(`${siteTitle(site)} on ${peer.name}: ${trimStop(entry.lastError || AUTH_LABELS[entry.auth] || 'Signed out')}.`, [signIn]));
    }
    return rows;
  });
}

function renderStatus(sites = state.sites) {
  state.sites = sites;
  renderCredentialProgress();
  renderLastSync();
  const cloudRows = state.cloudConnectors.filter((item) => item.requiresSignIn).map((item) => {
    const button = textButton('Sign in', 'ink-button small', () => showCloud(item));
    button.setAttribute('aria-label', `Sign in to ${item.name}`);
    return bannerRow(`Sign in to ${item.name} to resume syncing.`, [button]);
  });
  const rows = [...sites.filter(needsAttention).map(signInRow), ...cloudRows, ...peerRows()];
  const banner = $('signin-banner');
  banner.hidden = rows.length === 0;
  const container = $('signin-rows');
  const signature = rows.map((row) => row.textContent).join('\n');
  if (container.dataset.signature !== signature) {
    container.dataset.signature = signature;
    container.replaceChildren(...rows);
  }
}

// ---- Pages ----

function showPage(page, { animate = true } = {}) {
  const target = PAGES.includes(page) ? page : 'board';
  const entering = state.page !== target;
  if (entering && state.page === 'calendar') $('cal-dialog').close();
  state.page = target;
  for (const section of document.querySelectorAll('[data-view]')) {
    section.hidden = section.dataset.view !== target;
    if (section.hidden || !animate) section.classList.remove('screen-in');
    else if (entering) loading.enter([section], 'screen-in');
  }
  for (const item of document.querySelectorAll('[data-page]')) {
    if (item.dataset.page === target) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  if (target === 'settings') showSection(state.section);
  if (target === 'calendar' && !initialPending) {
    if (entering) $('app-main').scrollTop = 0;
    window.ticketCalendar.render();
  }
  if (entering && animate && target === 'board' && state.settings) animateBoardEntry();
  if (location.hash !== `#${target}`) history.replaceState(null, '', `#${target}`);
}

const CATEGORY_LABELS = { new: 'New', moved: 'Updated', done: 'Done', notice: 'Notice' };
const isVisibleEvent = (event) => event.audience === 'user' && Object.hasOwn(CATEGORY_LABELS, event.category);
const LOG_ICONS = { error: 'alert', success: 'check' };
const DAY_FORMAT = { weekday: 'long', month: 'long', day: 'numeric' };
const TIME_ONLY = { hour: 'numeric', minute: '2-digit' };
const MAX_EVENTS = 200;

function dayHeading(time, now = new Date()) {
  const day = new Date(time);
  const start = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const gap = Math.round((start(now) - start(day)) / 86400000);
  if (gap === 0) return 'Today';
  if (gap === 1) return 'Yesterday';
  return day.toLocaleDateString([], DAY_FORMAT);
}

function feedRow(event) {
  const row = el('div', `feed-row ${event.kind}`);
  const label = CATEGORY_LABELS[event.category];
  const mark = el('span', `feed-mark${label ? ' ' + event.category : ''}`, label || '');
  if (!label) mark.append(icon(LOG_ICONS[event.kind] || 'dot'));
  const body = el('span', 'feed-body');
  body.append(event.cardId
    ? textButton(event.message, 'text-button feed-message', () => focusCard(event.cardId))
    : el('span', 'feed-message', event.message));
  if (event.course) body.append(el('span', 'feed-course', event.course));
  if (event.items?.length) {
    const details = el('details', 'feed-items');
    details.append(el('summary', 'text-button', 'View deadlines'));
    for (const item of event.items) details.append(textButton(item.message, 'text-button feed-message', () => focusCard(item.cardId)));
    body.append(details);
  }
  const time = el('time', '', new Date(event.time).toLocaleTimeString([], TIME_ONLY));
  time.dateTime = new Date(event.time).toISOString();
  row.append(mark, body, time);
  return row;
}

// Show student-facing outcomes, newest first and grouped by day.
function renderActivity() {
  if (initialPending) return;
  const shown = state.events.filter(isVisibleEvent).slice().reverse();
  const nodes = [];
  let lastHeading = '';
  for (const event of shown) {
    const heading = dayHeading(event.time);
    if (heading !== lastHeading) { nodes.push(el('h2', 'feed-day', heading)); lastHeading = heading; }
    nodes.push(feedRow(event));
  }
  $('activity-log').replaceChildren(...nodes);
  $('activity-empty').hidden = shown.length > 0;
}

function appendEvent(event) {
  if (!isVisibleEvent(event)) return;
  state.events = [...state.events.slice(-(MAX_EVENTS - 1)), event];
  renderActivity();
}

// ---- Board ----

const boardLists = ['list-week', 'list-later', 'list-notices', 'list-done'];
let initialPending = true;

function boardPlaceholder(id) {
  const cards = el('div', id === 'list-done' ? 'stack grid' : 'stack');
  const notices = id === 'list-notices';
  for (let index = 0; index < 2; index += 1) {
    const ticket = el('div', notices ? 'skeleton-ticket skeleton-notice' : 'skeleton-ticket');
    const pills = el('span', 'skeleton-pills');
    pills.append(el('span', 'skeleton'), el('span', 'skeleton'));
    ticket.append(el('span', 'skeleton'), el('span', 'skeleton'), pills);
    if (notices) ticket.append(el('span', 'skeleton skeleton-notice-action'));
    cards.append(ticket);
  }
  return cards;
}

function animateBoardEntry() {
  const lists = state.showDone ? ['list-done'] : boardLists.slice(0, 3);
  lists.forEach((id) => loading.enter([...$(id).children], 'board-entry-up'));
}

function activityPlaceholder() {
  const feed = el('div', 'feed');
  for (let index = 0; index < 4; index += 1) {
    const row = el('div', 'skeleton-feed');
    row.append(el('span', 'skeleton'), el('span', 'skeleton'), el('span', 'skeleton'));
    feed.append(row);
  }
  return feed;
}

function choicePlaceholder() {
  const list = el('div', 'setup-choices choice-skeleton');
  for (let index = 0; index < 3; index += 1) {
    const row = el('div', 'row setup-option');
    row.append(el('span', 'skeleton choice-skeleton-check'), el('span', 'skeleton choice-skeleton-name'));
    list.append(row);
  }
  return list;
}

async function boardAction(button, work, render, label) {
  const card = button.closest('.calendar-page .ticket');
  const focused = button === document.activeElement;
  button.disabled = true;
  try { render(await loading.during(button, work, { label })); }
  catch (error) { toast(error.message, 'error'); }
  finally {
    button.disabled = false;
    if (card && focused && state.page === 'calendar' && document.activeElement === document.body) {
      focusTicketControl(card.dataset.cardId, '.check-button');
    }
  }
}

// The board, week and day dialog can each have a copy of the same ticket.
function focusTicketControl(id, selector, index = 0, { preventScroll = true } = {}) {
  const calendar = state.page === 'calendar';
  const dialog = $('cal-dialog').open;
  const root = dialog ? $('cal-list') : calendar ? $('cal-body') : document.querySelector('[data-view="board"]');
  const fallback = dialog ? $('cal-close') : $(calendar ? 'cal-today' : 'course-filter');
  const ticket = root.querySelector(`[data-card-id="${CSS.escape(id)}"]`);
  (ticket?.querySelectorAll(selector)[index] || fallback).focus({ preventScroll });
}

async function toggleSubtask(card, index, checkbox) {
  const subtasks = card.subtasks.map((task, i) => i === index ? { ...task, done: checkbox.checked } : task);
  const list = checkbox.closest('.subtasks');
  list.inert = true;
  try {
    renderBoard(await api.editCard(card.id, { subtasks }, card));
    announce(`${card.title}, ${subtasks.filter((task) => task.done).length} of ${subtasks.length} subtasks done`);
  } catch (error) {
    checkbox.checked = card.subtasks[index].done;
    toast(error.message, 'error');
  } finally {
    list.inert = false;
    focusTicketControl(card.id, '.subtasks input', index);
  }
}

const handlers = {
  edit: (card) => window.ticketEditor.open(card),
  toggleSubtask,
  done: (id, button) => boardAction(button, () => api.doneCard(id), renderBoard, 'Finishing ticket'),
  reopen: (id, button) => boardAction(button, () => api.reopenCard(id), renderBoard, 'Reopening ticket'),
};
const noticeHandlers = {
  open: (id, button) => boardAction(button, () => api.openNotice(id), renderNotices, 'Opening notice'),
  read: (id, button) => boardAction(button, () => api.readNotice(id), renderNotices, 'Marking notice read'),
  dismiss: (id, button) => boardAction(button, () => api.dismissNotice(id), renderNotices, 'Dismissing notice'),
};

const inCourse = (item) => !state.course || item.course === state.course;
// Past the look-ahead limit from Settings. Such work is tucked behind a chip that counts it, never dropped.
const tooFar = (card) => window.calendarDates.beyond(card, state.settings.lookAheadMonths);
const isShown = (card) => state.showFar || !tooFar(card);
const FAR_FORMAT = { month: 'short', day: 'numeric' };
const horizonLabel = () => window.calendarDates.horizon(state.settings.lookAheadMonths).toLocaleDateString([], FAR_FORMAT);

function renderFarChip(id, cards) {
  const chip = $(id);
  const count = cards.filter(tooFar).length;
  chip.hidden = count === 0;
  if (!count) return;
  chip.setAttribute('aria-pressed', String(state.showFar));
  chip.replaceChildren(`After ${horizonLabel()} `, el('span', 'count', count));
}

const byDoneAt = (a, b) => (Date.parse(b.doneAt) || 0) - (Date.parse(a.doneAt) || 0);

function fill(listId, countId, items, build, emptyText) {
  const list = $(listId);
  const hadItems = list.firstElementChild && !list.firstElementChild.classList.contains('empty');
  list.replaceChildren(...(items.length ? items.map(build) : [el('p', 'empty', emptyText)]));
  if (!items.length && hadItems) loading.enter([...list.children]);
  if (countId) $(countId).textContent = String(items.length);
}

// ---- Hand-made board order ----

const LAYOUT_KEY = 'ots.boardLayout';
const LANE_LISTS = { next7: 'list-week', later: 'list-later' };
const LANE_NAMES = { next7: 'Next 7 days', later: 'Later' };
let boardLayout = window.boardLayout.parse(remembered(LAYOUT_KEY, ''));
let drag = null;
let boardDeferred = false;
const laneOfList = (list) => Object.keys(LANE_LISTS).find((lane) => LANE_LISTS[lane] === list.id);

function draggable(card) {
  const node = window.tickets.card(card, handlers);
  node.tabIndex = 0;
  node.classList.add('draggable');
  node.setAttribute('aria-describedby', 'drag-hint');
  return node;
}

// Saves a move, redraws, keeps focus on the ticket and says where it went.
function moveTicket(id, lane, beforeId, afterId, { focus = false } = {}) {
  const card = state.cards.find((item) => item.id === id);
  if (!card) return renderBoard();
  if (lane === 'later' && Date.parse(card.dueAt) < Date.now()) {
    renderBoard();
    if (focus) $(LANE_LISTS.next7).querySelector(`[data-card-id="${CSS.escape(id)}"]`)?.focus();
    announce(`${card.title} is overdue, so it stays in Next 7 days`);
    return;
  }
  boardLayout = window.boardLayout.move(boardLayout, state.cards, id, lane, beforeId, afterId);
  remember(LAYOUT_KEY, JSON.stringify(boardLayout));
  renderBoard();
  const node = $(LANE_LISTS[lane]).querySelector(`[data-card-id="${CSS.escape(id)}"]`);
  if (!node) return;
  node.classList.add('drag-settle');
  node.addEventListener('animationend', () => node.classList.remove('drag-settle'), { once: true });
  if (focus) node.focus();
  const shown = [...$(LANE_LISTS[lane]).querySelectorAll('.ticket[data-card-id]')];
  announce(`Moved ${card.title} to ${LANE_NAMES[lane]}, position ${shown.indexOf(node) + 1} of ${shown.length}`);
}

function announce(text) {
  const live = $($('cal-dialog').open ? 'cal-announce' : 'board-announce');
  live.textContent = '';
  requestAnimationFrame(() => { live.textContent = text; });
}

// Alt with an arrow key moves the focused ticket: up and down inside its lane, left and right across.
function keyMove(event) {
  const node = event.target;
  if (!event.altKey || !node.matches?.('.ticket.draggable')) return;
  const lane = laneOfList(node.parentNode);
  const ids = [...node.parentNode.querySelectorAll('.ticket[data-card-id]')].map((item) => item.dataset.cardId);
  const index = ids.indexOf(node.dataset.cardId);
  const id = node.dataset.cardId;
  const moves = {
    ArrowUp: () => index > 0 && [lane, ids[index - 1], null],
    ArrowDown: () => index < ids.length - 1 && [lane, ids[index + 2] ?? null, ids[index + 1]],
    ArrowLeft: () => lane === 'later' && 'next7',
    ArrowRight: () => lane === 'next7' && 'later',
  };
  if (!moves[event.key]) return;
  event.preventDefault();
  const result = moves[event.key]();
  if (!result) {
    announce({ ArrowUp: 'Already first', ArrowDown: 'Already last', ArrowLeft: 'Already in Next 7 days', ArrowRight: 'Already in Later' }[event.key]);
    return;
  }
  if (Array.isArray(result)) { moveTicket(id, ...result, { focus: true }); return; }
  const other = [...$(LANE_LISTS[result]).querySelectorAll('.ticket[data-card-id]')].map((item) => item.dataset.cardId);
  moveTicket(id, result, other[index] ?? null, other.at(-1) ?? null, { focus: true });
}

function renderBoard(cards = state.cards) {
  if (initialPending) return;
  if (state.cards !== cards) {
    state.cards = cards;
    if (renderCourses()) renderNotices();
  }
  // A redraw mid-drag would pull the ticket out from under the pointer; it runs when the drag ends.
  if (drag?.active()) { boardDeferred = true; return; }
  boardDeferred = false;
  const lanes = { done: [], archive: [] };
  for (const card of cards.filter(inCourse)) lanes[card.lane]?.push(card);
  const now = Date.now();
  const build = (card) => window.tickets.card(card, handlers, now);
  const open = window.boardLayout.arrange(cards.filter(inCourse), boardLayout, now);
  fill('list-week', 'count-week', open.next7, draggable, 'Nothing due this week');
  renderFarChip('later-far', open.later);
  const later = open.later.filter(isShown);
  fill('list-later', 'count-later', later, draggable, later.length === open.later.length ? 'Nothing further out' : `Nothing else due by ${horizonLabel()}`);
  fill('list-done', null, [...lanes.done, ...lanes.archive].sort(byDoneAt), build, 'Nothing finished yet');
  $('count-done').textContent = String(lanes.done.length + lanes.archive.length);
  if (state.page === 'calendar') window.ticketCalendar.render();
}

function renderNotices(notices = state.notices) {
  if (initialPending) return;
  if (state.notices !== notices) {
    state.notices = notices;
    if (renderCourses()) renderBoard();
  }
  const shown = notices.filter((notice) => notice.status !== 'dismissed' && inCourse(notice));
  fill('list-notices', null, shown, (notice) => window.tickets.notice(notice, noticeHandlers), 'No notices');
  $('count-notices').textContent = String(shown.length);
  $('notices-clear').hidden = shown.length === 0;
}

async function clearNotices() {
  const button = $('notices-clear');
  if (button.disabled) return;
  if (document.activeElement === button) $('col-notices').focus({ preventScroll: true });
  button.disabled = true;
  try {
    renderNotices(await loading.during(button, () => api.dismissAllNotices(), { label: 'Clearing notices' }));
    toast('Notices cleared');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

function renderCourses() {
  const courses = [...new Set([...state.courses, ...state.cards.map(({ course }) => course), ...state.notices.map(({ course }) => course)].filter(Boolean))].sort();
  const filterRemoved = Boolean(state.course && !courses.includes(state.course));
  if (filterRemoved) state.course = '';
  for (const select of [$('course-filter'), $('cal-course')]) {
    select.replaceChildren(new Option('All courses', ''), ...courses.map((course) => new Option(course, course)));
    select.value = state.course;
  }
  $('ticket-courses').replaceChildren(...courses.map((course) => new Option(course, course)));
  return filterRemoved;
}

function setDone(show) {
  const entering = state.showDone !== show;
  state.showDone = show;
  $('done-toggle').setAttribute('aria-pressed', String(show));
  $('board').hidden = show;
  $('done-view').hidden = !show;
  if (entering && !initialPending) animateBoardEntry();
}

function focusCard(id) {
  showPage('board', { animate: false });
  const card = state.cards.find((item) => item.id === id);
  if (card && !isShown(card)) { state.showFar = true; renderBoard(); }
  setDone(['done', 'archive'].includes(card?.lane));
  if (state.course) { state.course = ''; renderCourses(); renderBoard(); renderNotices(); }
  const node = document.querySelector(`[data-view="board"] [data-card-id="${CSS.escape(String(id))}"]`);
  if (!node) return;
  node.scrollIntoView({ block: 'center' });
  node.classList.add('flash');
  node.setAttribute('tabindex', '-1');
  node.focus({ preventScroll: true });
  setTimeout(() => node.classList.remove('flash'), 2500);
}

function toTop() {
  $('app-main').scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function bind() {
  document.querySelector('[data-page="activity"]').hidden = !ACTIVITY_ENABLED;
  for (const item of document.querySelectorAll('[data-page]')) item.addEventListener('click', () => showPage(item.dataset.page));
  window.addEventListener('hashchange', () => showPage(location.hash.slice(1)));
  // The logo links to #board, which is also the lane grid's id; following it would scroll the header away.
  document.querySelector('.rail-logo').addEventListener('click', (event) => {
    event.preventDefault();
    showPage('board');
    toTop();
  });
  document.querySelector('[data-page="board"]').addEventListener('click', toTop);
  drag = window.boardDrag.attach({
    lists: Object.values(LANE_LISTS).map($),
    scroller: $('app-main'),
    onDrop: (id, list, beforeId, afterId) => moveTicket(id, laneOfList(list), beforeId, afterId),
    onEnd: () => { if (boardDeferred) renderBoard(); },
  });
  $('board').addEventListener('keydown', keyMove);
  // Opening at #board would otherwise start scrolled down to the lane grid.
  window.addEventListener('load', () => $('app-main').scrollTo({ top: 0 }), { once: true });
  $('done-toggle').addEventListener('click', () => setDone(!state.showDone));
  $('notices-clear').addEventListener('click', clearNotices);
  for (const id of ['later-far', 'cal-far']) {
    $(id).addEventListener('click', () => { state.showFar = !state.showFar; renderBoard(); });
  }
  const filters = [$('course-filter'), $('cal-course')];
  for (const filter of filters) {
    filter.addEventListener('change', () => {
      state.course = filter.value;
      for (const other of filters) other.value = state.course;
      renderBoard();
      renderNotices();
      if (state.page === 'board' && !initialPending) animateBoardEntry();
    });
  }
  window.ticketCalendar.bind();
  bindSettings();
  $('setup-dialog').addEventListener('close', () => {
    if (!$('setup-dialog').open) loading.cancel($('setup-content'));
  });
  $('activity-sync').addEventListener('click', async (event) => {
    if (!state.settings) return;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await loading.during(button, () => Promise.all([
        ...state.sites.filter(({ id }) => state.settings.enabled[id]).map(({ id }) => report(api.syncNow(id))),
        report(api.cloudSync()),
      ]), { label: 'Syncing' });
    } finally { button.disabled = false; }
  });
  api.onFocusCard(focusCard);
  api.onLink(renderLink);
  api.onBoard(renderBoard);
  api.onNotices(renderNotices);
  api.onLog(appendEvent);
  api.onStatus(({ sites }) => {
    renderStatus(sites);
    renderConnectors();
  });
  api.onCloud((connectors) => {
    state.cloudConnectors = connectors;
    renderStatus();
    renderConnectors();
  });
  // Relative times and urgency move with the clock.
  // Skipped while focus is on a card, so a keyboard or screen reader user keeps their place.
  setInterval(() => {
    renderLastSync();
    renderConnectors();
    if (!document.activeElement?.closest('#board, #done-view, #cal-body, #cal-dialog, #ticket-dialog')) renderBoard();
  }, SYNC_TICK_MS);
}

async function start() {
  document.body.classList.toggle('is-mac', navigator.userAgent.includes('Mac'));
  if (location.hash === '#describe') return; // the menu bar window: import.js runs it, without the board
  bind();
  showSection(remembered('ots.settingsSection', 'connectors'));
  showPage(location.hash.slice(1) || 'board');
  const regions = [
    ...boardLists.map((id) => [id, () => boardPlaceholder(id)]),
    ['activity-log', activityPlaceholder],
    ['connected-list', connectorPlaceholders],
    ['settings-notifications', () => settingsPlaceholders($('settings-notifications'))],
    ['settings-devices', () => settingsPlaceholders($('settings-devices'))],
    ['settings-general', () => settingsPlaceholders($('settings-general'))],
  ];
  const finish = regions.map(([id, placeholder]) => loading.begin($(id), { placeholder }));
  let initial;
  try { initial = await api.initial(); }
  catch (error) {
    regions.forEach(([id]) => $(id).append(el('p', 'form-error', 'Couldn’t load this section.')));
    throw error;
  } finally { finish.forEach((end) => end()); }
  initialPending = false;
  Object.assign(state, { settings: initial.settings, courses: initial.courses, cloudConnectors: initial.cloudConnectors });
  renderCourses();
  renderBoard(initial.cards);
  renderNotices(initial.notices);
  renderStatus(initial.sites);
  renderLink(initial.link);
  state.events = initial.events.filter(isVisibleEvent).slice(-MAX_EVENTS);
  renderActivity();
  state.platform = initial.platform;
  renderSettings();
  renderConnectors();
  animateBoardEntry();
  loading.enter([...$('activity-log').children, $('activity-empty')]);
  loading.enter([...$('settings-form').querySelectorAll('.settings-load-content .row')]);
  document.body.dataset.ready = 'true';
  if (state.settings.setupStep < 6) window.onboarding.run();
}

let setupView = 0;

// The course chooser for Brightspace, opened from onboarding, Settings and the connector rows.
function showCourses() {
  setupView += 1;
  const view = setupView;
  const dialog = $('setup-dialog');
  const content = $('setup-content');
  const actions = $('setup-actions');
  const error = $('setup-error');
  if (!dialog.open) dialog.showModal();
  $('setup-title').textContent = 'Choose your courses';
  $('setup-title').focus();
  content.replaceChildren();
  actions.replaceChildren();
  error.hidden = true;
  const save = textButton('Cancel', 'text-button', () => dialog.close());
  actions.append(save);
  loading.during(content, () => api.avenueCourses(), { placeholder: choicePlaceholder }).then((courses) => {
    if (view !== setupView || !dialog.open) return;
    const list = el('div', 'setup-choices');
    content.replaceChildren(list);
    const active = courses.filter((course) => course.isActive);
    if (!active.length) content.append(el('p', 'note', 'No active courses found.'));
    const selected = new Set(state.settings.avenueCourses ?? []);
    const follow = textButton('Save courses', 'ink-button', async () => {
      const buttons = [...dialog.querySelectorAll('button:not(:disabled)')];
      for (const item of buttons) item.disabled = true;
      error.hidden = true;
      try {
        await loading.during(follow, async () => {
          await applySettings({ avenueCourses: [...selected] });
          if (selected.size) await api.syncNow('avenue');
        }, { label: 'Saving courses' });
        dialog.close();
      } catch (failure) { error.textContent = failure.message; error.hidden = false; }
      finally { for (const item of buttons) item.disabled = false; }
    });
    actions.append(follow);
    const count = () => { follow.textContent = selected.size ? `Follow ${selected.size} ${selected.size === 1 ? 'course' : 'courses'}` : 'Save courses'; };
    const checks = active.map((course) => {
      const id = String(course.orgUnitId);
      const row = el('label', 'row setup-option');
      const check = el('input');
      check.type = 'checkbox';
      check.checked = selected.has(id);
      check.addEventListener('change', () => { if (check.checked) selected.add(id); else selected.delete(id); count(); });
      row.append(check, el('span', 'row-name', [course.code, course.name].filter(Boolean).join(' · ')));
      list.append(row);
      return [id, check];
    });
    if (checks.length > 1) list.before(textButton('Select active courses', 'text-button', () => {
      for (const [id, check] of checks) { selected.add(id); check.checked = true; }
      count();
    }));
    count();
    loading.enter([...list.children, ...content.querySelectorAll('.note')]);
  }).catch(() => {
    if (view === setupView && dialog.open) content.replaceChildren(el('p', 'note', 'Couldn’t load your courses.'), textButton('Try again', 'text-button', showCourses));
  });
}

start().catch((error) => toast(error.message, 'error'));

