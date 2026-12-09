'use strict';

const api = window.ots;
const { el, icon, textButton } = window.tickets;
const $ = (id) => document.getElementById(id);
const PAGES = ['board', 'activity', 'settings'];
const SYNC_TICK_MS = 30_000;
const SETTINGS_SECTIONS = ['connectors', 'notifications', 'general'];
const state = {
  page: 'board', settings: null, sites: [], cards: [], notices: [], courses: [], events: [],
  cloudConnectors: [],
  section: 'connectors',
  course: '', showDone: false,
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

function signInRow(site) {
  const { mfaNumber, state: authState } = site.auth;
  if (authState === 'waiting-mfa') {
    const show = textButton('Show sign-in', 'ink-button small', () => report(api.showSignIn(site.id)));
    const row = bannerRow(`Approve ${site.title} sign-in on your phone${mfaNumber ? ` with number ${mfaNumber}` : ''}.`, [show]);
    if (mfaNumber) row.prepend(mfaChip(mfaNumber));
    return row;
  }
  const signIn = textButton('Sign in', 'ink-button small', async () => {
    signIn.disabled = true;
    try {
      await connectConnector(site.id, { reconnect: true });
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

// ---- Link (settings) ----

const LINK_LABELS = { off: 'Off', starting: 'Starting', ok: 'On', 'no-token': 'Needs a GitHub token', auth: 'GitHub did not accept the token' };
const SEEN_FORMAT = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };

function peerRow(peer) {
  const row = el('div', 'link-peer');
  row.append(el('strong', '', peer.name), el('span', '', peer.lastSeenAt ? `Seen ${new Date(peer.lastSeenAt).toLocaleString([], SEEN_FORMAT)}` : 'Not seen yet'));
  if (peer.clockWarning) {
    const warning = el('span', 'link-peer-warning', `${peer.clockWarning}. Set its date and time automatically.`);
    warning.setAttribute('role', 'status');
    row.append(warning);
  }
  return row;
}

function renderLink(link = state.link) {
  state.link = link;
  $('link-state').textContent = LINK_LABELS[link.state] || link.lastError || 'Could not sync';
  $('link-token-saved').hidden = !link.hasToken;
  $('link-token-remove').hidden = !link.hasToken;
  const rows = link.peers.map(peerRow);
  if (!rows.length) {
    const empty = el('div', 'link-peer');
    empty.append(el('span', '', 'No other computers yet'));
    rows.push(empty);
  }
  $('link-peers').replaceChildren(...rows);
  renderStatus();
}

function showCheck(message, failed) {
  const result = $('link-check-result');
  result.textContent = message;
  result.className = failed ? 'error' : '';
}

async function saveLinkToken() {
  const field = $('link-token');
  if (!field.value.trim()) { field.focus(); return; }
  try {
    renderLink(await api.saveLinkToken(field.value));
    field.value = '';
    toast('Token saved');
  } catch (error) { field.value = ''; showCheck(error.message, true); }
}

async function checkLink() {
  showCheck('Checking', false);
  try {
    const { outcome, message } = await api.checkLink($('link-repo').value);
    showCheck(message, outcome !== 'ok');
  } catch (error) { showCheck(error.message, true); }
}

// ---- Pages ----

function showPage(page) {
  const target = PAGES.includes(page) ? page : 'board';
  state.page = target;
  for (const section of document.querySelectorAll('[data-view]')) section.hidden = section.dataset.view !== target;
  for (const item of document.querySelectorAll('[data-page]')) {
    if (item.dataset.page === target) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  if (target === 'settings') showSection(state.section);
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
  const shown = state.events.filter(isVisibleEvent).slice().reverse();
  const nodes = [];
  let lastHeading = '';
  for (const event of shown) {
    const heading = dayHeading(event.time);
    if (heading !== lastHeading) { nodes.push(el('h2', 'feed-day', heading)); lastHeading = heading; }
    nodes.push(feedRow(event));
  }
  $('activity-log').replaceChildren(...nodes);
  $('activity-log').removeAttribute('aria-busy');
  $('activity-empty').hidden = shown.length > 0;
}

function appendEvent(event) {
  if (!isVisibleEvent(event)) return;
  state.events = [...state.events.slice(-(MAX_EVENTS - 1)), event];
  renderActivity();
}

// ---- Board ----

const handlers = {
  done: (id) => api.doneCard(id).then(renderBoard, (error) => toast(error.message, 'error')),
  reopen: (id) => api.reopenCard(id).then(renderBoard, (error) => toast(error.message, 'error')),
};
const noticeHandlers = {
  open: (id) => api.openNotice(id).then(renderNotices, (error) => toast(error.message, 'error')),
  read: (id) => api.readNotice(id).then(renderNotices, (error) => toast(error.message, 'error')),
  dismiss: (id) => api.dismissNotice(id).then(renderNotices, (error) => toast(error.message, 'error')),
};

const inCourse = (item) => !state.course || item.course === state.course;
const byDue = (a, b) => (Date.parse(a.dueAt) || Infinity) - (Date.parse(b.dueAt) || Infinity);
const byDoneAt = (a, b) => (Date.parse(b.doneAt) || 0) - (Date.parse(a.doneAt) || 0);

function fill(listId, countId, items, build, emptyText) {
  $(listId).replaceChildren(...(items.length ? items.map(build) : [el('p', 'empty', emptyText)]));
  $(listId).removeAttribute('aria-busy');
  if (countId) $(countId).textContent = String(items.length);
}

function renderBoard(cards = state.cards) {
  if (state.cards !== cards) { state.cards = cards; renderCourses(); }
  const lanes = { next7: [], later: [], done: [], archive: [] };
  for (const card of cards.filter(inCourse)) lanes[card.lane]?.push(card);
  const now = Date.now();
  const build = (card) => window.tickets.card(card, handlers, now);
  fill('list-week', 'count-week', [...lanes.next7].sort(byDue), build, 'Nothing due this week');
  fill('list-later', 'count-later', [...lanes.later].sort(byDue), build, 'Nothing further out');
  fill('list-done', null, [...lanes.done, ...lanes.archive].sort(byDoneAt), build, 'Nothing finished yet');
  $('count-done').textContent = String(lanes.done.length + lanes.archive.length);
}

function renderNotices(notices = state.notices) {
  if (state.notices !== notices) { state.notices = notices; renderCourses(); }
  const shown = notices.filter((notice) => notice.status !== 'dismissed' && inCourse(notice));
  fill('list-notices', null, shown, (notice) => window.tickets.notice(notice, noticeHandlers), 'No notices');
  $('count-notices').textContent = String(shown.length);
}

function renderCourses() {
  const courses = [...new Set([...state.courses, ...state.cards.map(({ course }) => course), ...state.notices.map(({ course }) => course)].filter(Boolean))].sort();
  const addCourse = $('add-course').value;
  $('course-filter').replaceChildren(new Option('All courses', ''), ...courses.map((course) => new Option(course, course)));
  $('course-filter').value = state.course;
  $('add-course').replaceChildren(new Option('No course', ''), ...courses.map((course) => new Option(course, course)));
  $('add-course').value = courses.includes(addCourse) ? addCourse : '';
}

function setDone(show) {
  state.showDone = show;
  $('done-toggle').setAttribute('aria-pressed', String(show));
  $('board').hidden = show;
  $('done-view').hidden = !show;
}

function setAdding(open) {
  $('add-card').hidden = !open;
  if (open) $('add-title').focus();
}

async function addCard(event) {
  event.preventDefault();
  const title = $('add-title').value.trim();
  if (!title) { window.addMenu.shake($('add-card')); $('add-title').focus(); return; }
  const due = $('add-due').value;
  try {
    renderBoard(await api.addCard({ title, course: $('add-course').value, dueAt: due ? new Date(due).toISOString() : null }));
    $('add-title').value = '';
    $('add-due').value = '';
    setAdding(false);
  } catch (error) { window.addMenu.shake($('add-card')); toast(error.message, 'error'); }
}

function focusCard(id) {
  showPage('board');
  setDone(['done', 'archive'].includes(state.cards.find((card) => card.id === id)?.lane));
  if (state.course) { state.course = ''; $('course-filter').value = ''; renderBoard(); renderNotices(); }
  const node = document.querySelector(`[data-card-id="${CSS.escape(String(id))}"]`);
  if (!node) return;
  node.scrollIntoView({ block: 'center' });
  node.classList.add('flash');
  node.setAttribute('tabindex', '-1');
  node.focus({ preventScroll: true });
  setTimeout(() => node.classList.remove('flash'), 2500);
}

const UNITS = [['days', 1440], ['hours', 60], ['minutes', 1]];
// The largest unit that divides the time evenly, so 1440 reads as 1 day and 90 as 90 minutes.
function splitMinutes(minutes) {
  const [unit, size] = UNITS.find(([, size]) => minutes % size === 0) || UNITS[2];
  return { value: minutes / size, unit };
}
const joinMinutes = (value, unit) => Math.round(Number(value) * (UNITS.find(([name]) => name === unit)?.[1] ?? 1));

function renderNotifications() {
  const { notifications } = state.settings;
  $('notify-enabled').checked = notifications.enabled;
  notifications.offsets.forEach((offset, index) => {
    const { value, unit } = splitMinutes(offset.minutes);
    $(`notify-${index}-value`).value = value;
    $(`notify-${index}-unit`).value = unit;
    $(`notify-${index}-enabled`).checked = offset.enabled;
  });
  $('notify-banner').hidden = notifications.enabled || notifications.firstAsked;
}

async function answerNotifyPrompt(enable) {
  try {
    state.settings = await api.save({ ...state.settings, notifications: { ...state.settings.notifications, enabled: enable, firstAsked: true } });
    renderNotifications();
    // The test notification is what makes the system ask for permission, so it comes straight after the yes.
    if (enable) await api.testNotification();
  } catch (error) { toast(error.message, 'error'); }
}

function showSection(section) {
  const target = SETTINGS_SECTIONS.includes(section) ? section : 'connectors';
  state.section = target;
  remember('ots.settingsSection', target);
  for (const group of document.querySelectorAll('[data-section].group')) group.hidden = group.dataset.section !== target;
  for (const item of document.querySelectorAll('.settings-nav [data-section]')) {
    if (item.dataset.section === target) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
  }
  if (target === 'connectors') renderConnectors();
}

function renderSettings() {
  const { settings } = state;
  const setupIncomplete = settings.setupStep < 6;
  $('board-setup').hidden = !setupIncomplete && ['avenue', 'childsmath', 'loncapa'].some((id) => settings.enabled[id]);
  $('board-connect').textContent = setupIncomplete ? 'Resume setup' : 'Connect a course app';
  $('launch-at-login').checked = settings.launchAtLogin;
  $('theme').value = settings.theme;
  $('keep-awake').checked = settings.keepAwake;
  $('link-enabled').checked = settings.link.enabled;
  $('link-repo').value = settings.link.repo;
  $('link-name').value = settings.link.name;
  renderNotifications();
}

function readSettingsForm() {
  return {
    notifications: {
      ...state.settings.notifications,
      enabled: $('notify-enabled').checked,
      offsets: state.settings.notifications.offsets.map((offset, index) => ({
        enabled: $(`notify-${index}-enabled`).checked,
        minutes: joinMinutes($(`notify-${index}-value`).value, $(`notify-${index}-unit`).value),
      })),
    },
    launchAtLogin: $('launch-at-login').checked, theme: $('theme').value,
    keepAwake: $('keep-awake').checked,
    link: { enabled: $('link-enabled').checked, repo: $('link-repo').value, name: $('link-name').value },
  };
}

function showSaved(message) {
  const note = $('settings-saved');
  note.textContent = message;
  clearTimeout(showSaved.timer);
  showSaved.timer = setTimeout(() => { note.textContent = ''; }, 2000);
}

// Most fields save on change. Account names, passwords and the token only on their own buttons,
// so a half-typed account never starts a sign-in.
// Saves run one at a time; each reads the form when it starts, so a burst of changes collapses into one.
let saveChain = Promise.resolve(true);
let saveQueued = false;

function saveFields() {
  if (saveQueued) return saveChain;
  saveQueued = true;
  saveChain = saveChain.then(async () => {
    saveQueued = false;
    const error = $('settings-error');
    error.hidden = true;
    try {
      state.settings = await api.save(readSettingsForm());
      renderNotifications();
      showSaved('Saved');
      return true;
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
      return false;
    }
  });
  return saveChain;
}

function bindSettings() {
  $('board-connect').addEventListener('click', () => {
    if (state.settings.setupStep < 6) { showSetup(Math.min(state.settings.setupStep, 4)); return; }
    showPage('settings');
    showSection('connectors');
    showCatalogue();
  });
  $('add-connector').addEventListener('click', showCatalogue);
  $('activity-sync').addEventListener('click', () => {
    for (const site of state.sites) if (state.settings.enabled[site.id]) report(api.syncNow(site.id));
    report(api.cloudSync());
  });
  $('settings-form').addEventListener('change', (event) => {
    if (event.target.id !== 'link-token') void saveFields();
  });
  $('link-token-save').addEventListener('click', saveLinkToken);
  $('link-token').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void saveLinkToken();
  });
  $('link-token-remove').addEventListener('click', () => api.removeLinkToken().then((link) => { renderLink(link); toast('Token removed'); }, (error) => toast(error.message, 'error')));
  $('link-check').addEventListener('click', checkLink);
  $('notify-test').addEventListener('click', () => report(api.testNotification().then(({ shown }) => { if (!shown) toast('This computer cannot show notifications', 'error'); })));
  $('notify-open-os').addEventListener('click', () => report(api.openNotificationSettings()));
  $('notify-yes').addEventListener('click', () => void answerNotifyPrompt(true));
  $('notify-no').addEventListener('click', () => void answerNotifyPrompt(false));
  for (const item of document.querySelectorAll('.settings-nav [data-section]')) item.addEventListener('click', () => showSection(item.dataset.section));
  api.onFocusCard(focusCard);

}

function bind() {
  for (const item of document.querySelectorAll('[data-page]')) item.addEventListener('click', () => showPage(item.dataset.page));
  window.addEventListener('hashchange', () => showPage(location.hash.slice(1)));
  $('add-card').addEventListener('submit', addCard);
  $('add-cancel').addEventListener('click', () => setAdding(false));
  $('add-card').addEventListener('keydown', (event) => { if (event.key === 'Escape') setAdding(false); });
  $('done-toggle').addEventListener('click', () => setDone(!state.showDone));
  $('course-filter').addEventListener('change', () => { state.course = $('course-filter').value; renderBoard(); renderNotices(); });
  bindSettings();
  api.onLink(renderLink);
  api.onBoard(renderBoard);
  api.onNotices(renderNotices);
  api.onLog(appendEvent);
  api.onStatus(({ sites }) => {
    const before = state.sites.filter(needsAttention).map(({ id }) => id).join(',');
    renderStatus(sites);
    if (state.settings && before !== sites.filter(needsAttention).map(({ id }) => id).join(',')) renderConnectors();
  });
  api.onCloud((connectors) => {
    state.cloudConnectors = connectors;
    renderStatus();
    if (state.settings) renderConnectors();
  });
  // Relative times and urgency move with the clock.
  // Skipped while focus is on a card, so a keyboard or screen reader user keeps their place.
  setInterval(() => {
    renderLastSync();
    if (!document.activeElement?.closest('#board, #done-view')) renderBoard();
  }, SYNC_TICK_MS);
}

async function start() {
  document.body.classList.toggle('is-mac', navigator.userAgent.includes('Mac'));
  bind();
  const initial = await api.initial();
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
  showSection(remembered('ots.settingsSection', 'connectors'));
  showPage(location.hash.slice(1) || 'board');
  document.body.dataset.ready = 'true';
  if (state.settings.setupStep < 6) showSetup(Math.min(state.settings.setupStep, 4));
}

const SCHOOL_CONNECTORS = [
  ['avenue', 'D2L Brightspace (Avenue to Learn)'],
  ['childsmath', 'Child’s Math'],
  ['loncapa', 'LON-CAPA'],
];

function applySettings(patch) {
  const save = saveChain.then(async () => {
    state.settings = await api.save(patch);
    renderSettings();
    renderConnectors();
  });
  saveChain = save.catch(() => {});
  return save;
}

function connectSchool(id) {
  const dialog = $('credential-dialog');
  const form = $('credential-form');
  const password = $('credential-password');
  const username = $('credential-user');
  const error = $('credential-error');
  const title = SCHOOL_CONNECTORS.find(([key]) => key === id)[1];
  $('credential-title').textContent = `Connect ${title}`;
  $('credential-user-label').textContent = id === 'loncapa' ? 'LON-CAPA username' : 'MacID';
  username.value = id === 'loncapa' ? state.settings.loncapaUser : state.settings.macId;
  password.value = '';
  error.hidden = true;
  dialog.showModal();
  return new Promise((resolve) => {
    const buttons = [...form.querySelectorAll('button')];
    let busy = false;
    async function connect(credentials) {
      busy = true;
      buttons.forEach((button) => { button.disabled = true; });
      error.hidden = false;
      error.textContent = 'Complete any sign-in approval on your phone.';
      try {
        const settings = await api.connect(id, credentials);
        resolve(settings);
        dialog.close();
      } catch (failure) {
        error.textContent = failure.message;
      } finally {
        busy = false;
        password.value = '';
        buttons.forEach((button) => { button.disabled = false; });
      }
    }
    form.onsubmit = (event) => {
      event.preventDefault();
      void connect({ username: username.value, password: password.value, domain: state.settings.loncapaDomain });
    };
    $('credential-provider').onclick = () => { void connect(); };
    $('credential-cancel').onclick = () => dialog.close();
    dialog.oncancel = (event) => { if (busy) event.preventDefault(); };
    dialog.onclose = () => { password.value = ''; resolve(null); };
  });
}

const plural = (amount, label) => `${amount} ${label}${amount === 1 ? '' : 's'}`;
const cloudConnected = (item) => ['needs-you', 'connected'].includes(item.status);
const hasMacCalendar = () => state.platform === 'darwin';

function updateSchool(settings) {
  state.settings = settings;
  renderSettings();
  renderConnectors();
}

async function connectConnector(id, { reconnect = false } = {}) {
  const updated = await (reconnect ? api.connect(id) : connectSchool(id));
  if (updated) updateSchool(updated);
  return Boolean(updated);
}

function connectionRow(name, detail, action, task) {
  const row = el('div', 'row connection-row');
  const label = el('div', 'row-name', name);
  if (detail) label.append(el('small', 'note', detail));
  const button = textButton(action, 'chip-button', async () => {
    button.disabled = true;
    try { await task(); }
    catch (error) { toast(error.message, 'error'); }
    finally { button.disabled = false; }
  });
  button.setAttribute('aria-label', `${action} ${name}`);
  row.append(label, button);
  return row;
}

function showManage(name, options, disconnect) {
  const dialog = $('manage-dialog');
  const title = $('manage-title');
  title.textContent = name;
  $('manage-content').replaceChildren(
    ...options,
    connectionRow('Connection', '', 'Disconnect', async () => {
      if (!window.confirm(`Disconnect ${name}?`)) return;
      await disconnect();
      dialog.close();
    }),
  );
  dialog.showModal();
  title.focus();
}

function connectorRow(id, name, after = () => {}) {
  const active = state.settings.enabled[id];
  const selected = (id === 'avenue' ? state.settings.avenueCourses : state.settings.followedCourseApps[id]) ?? null;
  const signedOut = state.sites.some((site) => site.id === id && needsAttention(site));
  const detail = !active ? '' : signedOut ? 'Sign-in required' : selected === null ? 'Following all courses' : `Following ${plural(selected.length, 'course')}`;
  const choose = () => id === 'avenue' ? showSetup(2, true) : showSchoolScopes(id, name, after);
  return connectionRow(name, detail, active ? 'Manage' : 'Connect', async () => {
    if (!active) {
      if (!(await connectConnector(id))) return;
      after();
      if (id === 'avenue') choose();
      return;
    }
    const options = [connectionRow('Followed courses', detail, 'Choose', () => {
      $('manage-dialog').close();
      choose();
    })];
    if (signedOut) options.unshift(connectionRow('Sign-in required', '', 'Sign in', async () => {
      await connectConnector(id, { reconnect: true });
      $('manage-dialog').close();
    }));
    showManage(name, options, async () => {
      updateSchool(await api.disconnect(id));
      after();
    });
  });
}

function cloudRow(item, after = () => {}) {
  const connected = cloudConnected(item);
  const isTeams = item.id === 'teams';
  const needsSignIn = item.status === 'needs-you';
  const detail = needsSignIn ? 'Check account access' : isTeams
    ? `Following ${plural(item.selection.length, 'team')}`
    : item.selection.map(({ name }) => name).join(', ') || 'Choose a calendar';
  return connectionRow(item.name, connected ? detail : '', connected ? 'Manage' : 'Connect', () => {
    if (!connected) { showCloud(item, after); return; }
    showManage(item.name, [
      connectionRow(needsSignIn ? 'Account access' : isTeams ? 'Followed teams' : 'Destination', detail, needsSignIn ? 'Reconnect' : 'Choose', () => {
        $('manage-dialog').close();
        showCloud(item, after);
      }),
    ], async () => {
      await api.cloudDisconnect(item.id);
      after();
    });
  });
}

function appleRow(after = () => {}) {
  const name = 'Apple Calendar';
  const { appleCalendar, appleCalendarDestination } = state.settings;
  const detail = appleCalendarDestination || 'OnTheSamePage';
  return connectionRow(name, appleCalendar ? detail : '', appleCalendar ? 'Manage' : 'Connect', async () => {
    if (!appleCalendar) {
      if ((await api.calendarAccess(true)) !== 'granted') throw new Error('Allow Calendar access in System Settings to connect.');
      showAppleCalendar(after);
      return;
    }
    showManage(name, [
      connectionRow('Destination', detail, 'Choose', () => {
        $('manage-dialog').close();
        showAppleCalendar(after);
      }),
    ], async () => {
      await applySettings({ appleCalendar: false });
      after();
    });
  });
}

function availableCloud() {
  return state.cloudConnectors.filter((item) => item.status !== 'unavailable' && (item.id !== 'icloud' || !hasMacCalendar() || cloudConnected(item)));
}

function renderConnectors() {
  const groups = { 'Course apps': [], Calendars: [] };
  const catalogue = { 'Course apps': [], Calendars: [] };
  const host = $('connector-catalogue');
  const close = () => $('catalogue-dialog').close();
  for (const [id, name] of SCHOOL_CONNECTORS) {
    const active = state.settings.enabled[id];
    (active ? groups : catalogue)['Course apps'].push(connectorRow(id, name, active ? undefined : close));
  }
  for (const item of availableCloud()) {
    const active = cloudConnected(item);
    (active ? groups : catalogue)[item.id === 'teams' ? 'Course apps' : 'Calendars'].push(cloudRow(item, active ? undefined : close));
  }
  if (hasMacCalendar()) {
    const active = state.settings.appleCalendar;
    (active ? groups : catalogue).Calendars.unshift(appleRow(active ? undefined : close));
  }
  function renderGroups(container, entries, empty) {
    const sections = Object.entries(entries).filter(([, rows]) => rows.length).map(([name, rows]) => {
      const section = el('section', 'connector-group');
      const list = el('div', 'rows');
      list.append(...rows);
      section.append(el('h3', '', name), list);
      return section;
    });
    container.replaceChildren(...(sections.length ? sections : [el('p', 'empty', empty)]));
  }
  renderGroups($('connected-list'), groups, 'Add a course app or calendar to start syncing.');
  renderGroups(host, catalogue, 'All available connectors are connected.');
}

function showCatalogue() {
  renderConnectors();
  $('catalogue-dialog').showModal();
  $('catalogue-title').focus();
}

function showSchoolScopes(id, name, after = () => {}) {
  const saved = state.settings.followedCourseApps[id];
  showCloud({ id, name, selection: saved?.map((id) => ({ id })) || [], schoolScoped: true, defaultAll: saved === null, status: 'connected' }, after);
}

function showAppleCalendar(after = () => {}) {
  const destination = state.settings.appleCalendarDestination;
  const selection = destination ? [{ id: destination === 'OnTheSamePage' ? 'new-calendar' : destination }] : [];
  showCloud({ id: 'apple-native', name: 'Apple Calendar', selection, status: 'connected' }, after);
}

let cloudView = 0;

function showCloud(item, after = () => {}) {
  const view = ++cloudView;
  const dialog = $('cloud-dialog');
  const title = $('cloud-title');
  const content = $('cloud-content');
  const actions = $('cloud-actions');
  const message = $('cloud-message');
  let busy = false;
  let signingIn = false;
  title.textContent = item.name;
  function button(text, callback, primary = false) {
    const control = textButton(text, primary ? 'ink-button' : 'text-button', async () => {
      if (busy) return;
      busy = true;
      const buttons = [...actions.querySelectorAll('button')];
      buttons.filter((node) => node.textContent !== 'Close').forEach((node) => { node.disabled = true; });
      try { await callback(); }
      catch (error) { if (view === cloudView && dialog.open) message.textContent = error.message; }
      finally { busy = false; buttons.forEach((node) => { node.disabled = false; }); }
    });
    actions.append(control);
  }
  function reset() {
    content.replaceChildren();
    actions.replaceChildren();
    actions.append(textButton('Close', 'text-button', () => {
      if (busy && !signingIn) return;
      if (signingIn) report(api.cloudCancel(item.id));
      dialog.close();
    }));
    message.textContent = '';
  }
  function choose(choices) {
    reset();
    const multiple = item.id === 'teams' || item.schoolScoped;
    title.textContent = item.schoolScoped ? 'Choose your courses' : item.id === 'teams' ? 'Choose your teams' : 'Choose a calendar';
    const selected = new Set((item.defaultAll ? choices : item.selection).map(({ id }) => id));
    const items = multiple ? choices
      : [{ id: 'new-calendar', name: 'OnTheSamePage calendar' }, ...choices];
    if (!multiple && items.length && !items.some(({ id }) => selected.has(id))) selected.add(items[0].id);
    const fields = items.map(({ id, name }) => {
      const input = el('input');
      input.type = multiple ? 'checkbox' : 'radio';
      input.name = 'cloud-destination';
      input.value = id;
      input.checked = selected.has(id);
      const row = el('label', 'row setup-option');
      row.append(input, el('span', 'row-name', name));
      content.append(row);
      return input;
    });
    if (!fields.length) message.textContent = item.schoolScoped ? 'There are no separate course pages to choose.' : item.id === 'teams' ? 'No teams found.' : 'No calendars found.';
    else button(item.schoolScoped ? 'Save courses' : item.id === 'teams' ? 'Save teams' : 'Publish here', async () => {
      const destinations = fields.filter(({ checked }) => checked).map(({ value }) => value);
      if (item.id === 'apple-native') {
        state.settings = await api.calendarDestination(destinations[0]);
        renderSettings();
        renderConnectors();
      } else if (item.schoolScoped) {
        state.settings = await api.courseAppFollow(item.id, destinations);
        renderSettings();
      } else await api.cloudSelect(item.id, destinations);
      dialog.close();
      after();
    }, true);
  }
  function signIn() {
    reset();
    if (item.id === 'icloud') {
      const email = el('input');
      email.type = 'email';
      email.autocomplete = 'username';
      email.setAttribute('aria-label', 'Apple Account email');
      const password = el('input');
      password.type = 'password';
      password.autocomplete = 'off';
      password.setAttribute('aria-label', 'App-specific password');
      const emailLabel = el('label', 'row-name', 'Apple Account email');
      emailLabel.append(email);
      const keyLabel = el('label', 'row-name', 'App-specific password');
      keyLabel.append(password);
      content.append(emailLabel, keyLabel);
      message.textContent = 'Create an app-specific password in your Apple Account.';
      button('Connect', async () => {
        try { choose(await api.cloudConnect(item.id, { username: email.value, password: password.value })); }
        finally { password.value = ''; }
      }, true);
    } else {
      const autoCalendar = ['google', 'outlook'].includes(item.id);
      if (autoCalendar) message.textContent = 'Deadlines will publish to your OnTheSamePage calendar. You can change it in Settings.';
      button(autoCalendar ? 'Sign in and sync' : 'Sign in', async () => {
        signingIn = true;
        message.textContent = 'Finish signing in in your browser.';
        try {
          if (autoCalendar) {
            const result = await api.cloudConnectCalendar(item.id);
            if (view !== cloudView || !dialog.open) return;
            if (result.publishing) {
              dialog.close();
              toast('Calendar connected. Syncing deadlines…');
              after();
            } else {
              choose(result.choices);
              message.textContent = result.detail;
            }
          } else {
            const choices = await api.cloudConnect(item.id);
            if (view === cloudView && dialog.open) choose(choices);
          }
        } finally { signingIn = false; }
      }, true);
    }
  }
  reset();
  dialog.oncancel = (event) => {
    if (signingIn) report(api.cloudCancel(item.id));
    else if (busy) event.preventDefault();
  };
  dialog.showModal();
  title.focus();
  if (item.status === 'connected') {
    message.textContent = 'Loading choices…';
    (item.schoolScoped ? api.courseAppChoices(item.id) : item.id === 'apple-native' ? api.calendarChoices() : api.cloudChoices(item.id)).then((choices) => { if (view === cloudView && dialog.open) choose(choices); }).catch((error) => {
      if (view === cloudView && dialog.open) { if (item.id !== 'apple-native' && !item.schoolScoped) signIn(); message.textContent = error.message; }
    });
  } else signIn();
}

let setupView = 0;

function showSetup(step, standalone = false) {
  setupView += 1;
  const view = setupView;
  const dialog = $('setup-dialog');
  const content = $('setup-content');
  const actions = $('setup-actions');
  const error = $('setup-error');
  if (step === 6) { dialog.close(); showPage('board'); return; }
  if (!dialog.open) dialog.showModal();
  $('setup-title').textContent = ['Welcome to OnTheSamePage', 'Connect Brightspace', 'Choose your courses', 'Connect a calendar', 'Other course apps'][step];
  $('setup-title').focus();
  content.replaceChildren();
  actions.replaceChildren();
  error.hidden = true;
  const back = $('setup-back');
  back.hidden = standalone || step === 0;
  const move = async (next) => {
    await applySettings({ setupStep: next });
    showSetup(next);
  };
  back.onclick = () => report(move(step === 3 && !state.settings.enabled.avenue ? 1 : step - 1));
  function action(name, task, style = 'ink-button', target = actions) {
    const button = textButton(name, style, async () => {
      const buttons = [...dialog.querySelectorAll('button:not(:disabled)')];
      for (const item of buttons) item.disabled = true;
      error.hidden = true;
      try { await task(); }
      catch (failure) { error.textContent = failure.message; error.hidden = false; }
      finally { for (const item of buttons) item.disabled = false; }
    });
    target.append(button);
    return button;
  }
  async function connect(id) {
    return connectConnector(id);
  }
  if (step === 0) {
    const mark = icon('logo');
    mark.classList.add('setup-logo');
    mark.setAttribute('aria-hidden', 'true');
    content.append(mark, el('p', 'note', 'Bring your course deadlines and notices into one place.'));
    action('Get started', () => move(1));
    action('Open board', () => move(6), 'text-button');
  } else if (step === 1) {
    content.append(el('p', 'note', 'Connect D2L Brightspace (Avenue to Learn) to bring in your deadlines and notices.'));
    action(state.settings.enabled.avenue ? 'Choose courses' : 'Connect Brightspace', async () => {
      if (!state.settings.enabled.avenue && !(await connect('avenue'))) return;
      await move(2);
    });
    action('Skip for now', () => move(3), 'text-button');
  } else if (step === 2) {
    action(standalone ? 'Cancel' : 'Skip for now', () => standalone ? dialog.close() : move(3), 'text-button');
    content.append(el('p', 'note', 'Checking your enrolments…'));
    api.avenueCourses().then((courses) => {
      if (view !== setupView || !dialog.open) return;
      const list = el('div', 'setup-choices');
      content.replaceChildren(list);
      const active = courses.filter((course) => course.isActive);
      if (!active.length) content.append(el('p', 'note', 'No active courses found.'));
      const selected = new Set(state.settings.avenueCourses ?? []);
      const follow = action('Save courses', async () => {
        await applySettings({ avenueCourses: [...selected], ...(!standalone && { setupStep: 3 }) });
        if (selected.size) await api.syncNow('avenue');
        if (standalone) dialog.close(); else showSetup(3);
      });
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
    }).catch(() => {
      if (view === setupView && dialog.open) content.replaceChildren(el('p', 'note', 'Couldn’t load your courses. Try again from Connectors.'), textButton('Try again', 'text-button', () => showSetup(2, standalone)));
    });
  } else if (step === 3) {
    if (hasMacCalendar()) content.append(appleRow(() => showSetup(3)));
    for (const item of availableCloud().filter(({ id }) => id !== 'teams')) content.append(cloudRow(item, () => showSetup(3)));
    if (!content.children.length) content.append(el('p', 'note', 'There are no calendars available in this build.'));
    const hasCalendar = state.settings.appleCalendar || availableCloud().some(({ id, selection }) => id !== 'teams' && selection.length);
    action(hasCalendar ? 'Continue' : 'Skip for now', () => move(4));
  } else if (step === 4) {
    for (const [id, name] of SCHOOL_CONNECTORS.slice(1)) content.append(connectorRow(id, name, () => showSetup(4)));
    const teams = availableCloud().find(({ id }) => id === 'teams');
    if (teams) content.append(cloudRow(teams, () => showSetup(4)));
    action('Open board', async () => {
      await move(6);
      for (const site of state.sites) {
        if (state.settings.enabled[site.id]) report(api.syncNow(site.id));
      }
      report(api.cloudSync());
    });
  }
}

start().catch((error) => toast(error.message, 'error'));
