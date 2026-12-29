'use strict';

const { app, BrowserWindow, clipboard, ipcMain, Menu, Notification, Tray, shell, nativeImage, nativeTheme, net, screen, session, safeStorage, powerMonitor, powerSaveBlocker } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { validateSettings, expandHome } = require('./config.cjs');
const { SettingsStore, ACCOUNTS } = require('./storage.cjs');
const { SITES, setBrightspaceHost, usesOwnPages, accountFor } = require('./sites.cjs');
const { findBrightspaceHost } = require('./brightspace.cjs');
const { createNetFetch } = require('./net-fetch.cjs');
const { createSessionManager, retryOnExpiry, signInProblem } = require('./session/session-manager.cjs');
const { attachInteractive, signInDriver } = require('./auth/signin.cjs');
const { ENTRY: SIGN_IN_ENTRY } = require('./auth/flows.cjs');
const { createHiddenBrowser, READ_CHILDSMATH_PAGE, READ_LONCAPA_PAGE } = require('./hidden-browser.cjs');
const { createScheduler } = require('./sync/scheduler.cjs');
const { listAvenueCourses, runAvenueSync, runAvenueDeadlines, summarize: summarizeAvenue } = require('./sync/avenue/sync.cjs');
const { runChildsMathSync, courseChoices: childsMathChoices, summarize: summarizeChildsMath } = require('./sync/childsmath/sync.cjs');
const { runLoncapaSync, courseChoices: loncapaChoices, summarize: summarizeLoncapa } = require('./sync/loncapa/sync.cjs');
const { createLock } = require('./sync/lock.cjs');
const { skipReason, createSkipNotes } = require('./sync/deadline-skip.cjs');
const { decideDeadlineRun } = require('./sync/deadline-mode.cjs');
const { loadLedger } = require('./sync/ledger.cjs');
const { openBoard } = require('./board/store.cjs');
const { createBoardApi } = require('./board/api.cjs');
const { extractTickets } = require('./ai/providers.cjs');
const { MAX_TICKETS, cleanTicket, addTickets } = require('./ai/ticket.cjs');
const { loadOrCreateToken } = require('./board/token.cjs');
const { ingestAvenue, ingestChildsMath, ingestLoncapa } = require('./board/ingest.cjs');
const { reconcileCalendar } = require('./board/calendar-sync.cjs');
const { mergeDuplicates } = require('./board/dedupe.cjs');
const { startMenuBar } = require('./menu-bar.cjs');
const { getDeviceId } = require('./device-id.cjs');
const { createGithubRemote } = require('./replica/remote-github.cjs');
const { createReplicator } = require('./replica/replicator.cjs');
const { TOKEN_PAGE } = require('./replica/link-token.cjs');
const { AUTH_STATES } = require('./replica/replica-file.cjs');
const { buildStatus } = require('./replica/status.cjs');
const { createLinkControl, buildLinkState, nextBanner, createRequestHandler, handledFile } = require('./replica/link-control.cjs');
const { createCalendar } = require('./calendar.cjs');
const { openNotices } = require('./notices/store.cjs');
const { importAvenueNotices } = require('./notices/avenue.cjs');
const { isAvenueUrl } = require('./notices/links.cjs');
const { dueReminders } = require('./reminders/reminders.cjs');
const activityEvents = require('./activity/events.cjs');
const { createSentStore } = require('./reminders/sent-store.cjs');
const { CLIENT_KEYS } = require('./connectors/providers.cjs');
const { buildSnapshot, publishSnapshot, readGroupId } = require('./widgets/snapshot.cjs');
const { createConnectorService } = require('./connectors/service.cjs');
const { isTeamsUrl } = require('./connectors/sync.cjs');
const { openActivityLog } = require('./activity-log.cjs');

const LANE_REFRESH_MS = 60 * 60 * 1000;
// Standby waits this long for the link's first pull, so a launch does not run what the other computer already has.
const LINK_SETTLE_MS = 5 * 60 * 1000;
// Windows has no "opened at login" flag; the login item passes this argument instead.
const HIDDEN_ARG = '--hidden';
const isMac = process.platform === 'darwin';
const UI_FILE = path.join(__dirname, 'renderer', 'index.html');
const UI_URL = pathToFileURL(UI_FILE).href;
const smokeTest = process.argv.includes('--smoke-test');
if (smokeTest) app.setPath('userData', path.join(os.tmpdir(), `onthesamepage-smoke-${process.pid}`));
// Keep the existing Electron profile and its encrypted credentials across the rename.
if (!smokeTest) app.setPath('userData', path.join(app.getPath('appData'), 'OnTheSamePage'));
app.setName('OnTheSamePage');
// Windows groups notifications and the taskbar entry under this id.
if (process.platform === 'win32') app.setAppUserModelId('app.onthesamepage.desktop');
if (!smokeTest && !app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => showWindow());

let window;
let describeWindow;
let describeHiddenAt = 0;
let tray;
let store;
let settings;
let quitting = false;
let events = [];
let eventSequence = 0;
let activityLog;
let sessions;
let scheduler;
let cloudConnectors;
const cloudChecks = new Map();
const cloudPending = new Set();
const connecting = new Set();
let settingsWrites = Promise.resolve();

function saveSettings(patch) {
  const write = settingsWrites.then(async () => {
    settings = await store.save({ ...settings, ...patch(settings) });
    setBrightspaceHost(settings.brightspaceHost);
    return settings;
  });
  settingsWrites = write.catch(() => {});
  return write;
}
let board;
let boardApi;
let notices;
// The full Brightspace crawl and the light deadlines pass take turns; neither crawls or signs in beside the other.
const avenueLock = createLock();
const deadlineNotes = createSkipNotes((message) => log(message));
let replicator = null;
let replicaRemote;
let deviceId;
let linkControl;
let linkHasToken = false;
let linkStartedAt = 0;
let awakeBlockerId = null;
// This computer's MFA banner for its replica: { site, mfaNumber, at } while a sign-in waits on the phone.
let mfaBanner = null;
const calendar = createCalendar();
const hidden = createHiddenBrowser({ BrowserWindow, session, log });
// Per source: when it last synced cleanly, when it last tried, and why it last failed. In memory for now.
let health = Object.fromEntries(Object.keys(SITES).map((id) => [id, { lastOkAt: null, lastAttemptAt: null, lastError: '' }]));
// Jobs in flight per source. A count, because the scheduler's watchdog can give up on a run and start another.
let running = Object.fromEntries(Object.keys(SITES).map((id) => [id, 0]));

function send(channel, value) {
  if (window && !window.isDestroyed()) window.webContents.send(channel, value);
}

// meta: { audience: 'user', category, course } for what the student should read; anything else is technical detail.
function log(message, kind = 'info', meta = {}) {
  const event = activityEvents.normalizeEvent({ id: `${Date.now()}-${++eventSequence}`, time: Date.now(), message, kind, ...meta });
  activityLog?.append(event);
  if (activityEvents.isVisible(event)) {
    events = [...events.slice(-199), event];
    send('app:log', event);
  }
}

function showWindow() {
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

// The app's own page. It never navigates away or opens another window.
function createUiWindow(options) {
  const ui = new BrowserWindow({
    title: 'OnTheSamePage', backgroundColor: WINDOW_BACKGROUND[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'], ...options,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true,
      nodeIntegration: false, sandbox: true, spellcheck: false, backgroundThrottling: false,
    },
  });
  ui.webContents.on('will-navigate', (event) => event.preventDefault());
  ui.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return ui;
}

const DESCRIBE_SIZE = Object.freeze({ width: 420, height: 440 });

// Describe it on its own, beside the tray icon: under it on a Mac, above the taskbar on Windows.
// The window is kept after the first click, so a half-typed draft is still there the next time.
function showDescribe(iconBounds) {
  const { workArea } = screen.getDisplayMatching(iconBounds);
  const { width, height } = DESCRIBE_SIZE;
  const x = Math.round(Math.min(Math.max(iconBounds.x + iconBounds.width / 2 - width / 2, workArea.x), workArea.x + workArea.width - width));
  const atTop = iconBounds.y < workArea.y + workArea.height / 2;
  const y = Math.round(atTop ? Math.max(workArea.y, iconBounds.y + iconBounds.height) : workArea.y + workArea.height - height);
  if (describeWindow) {
    describeWindow.setPosition(x, y);
    describeWindow.show();
    return describeWindow;
  }
  describeWindow = createUiWindow({
    ...DESCRIBE_SIZE, x, y, show: false, frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true,
    // A panel takes the keyboard without bringing the board forward, and opens over full-screen apps.
    ...(isMac ? { type: 'panel' } : {}),
  });
  describeWindow.once('ready-to-show', () => { if (!smokeTest) describeWindow.show(); });
  describeWindow.on('blur', () => { describeHiddenAt = Date.now(); describeWindow.hide(); });
  describeWindow.on('close', (event) => { if (!quitting) { event.preventDefault(); describeWindow.hide(); } });
  describeWindow.on('closed', () => { describeWindow = null; });
  void describeWindow.loadFile(UI_FILE, { hash: 'describe' });
  return describeWindow;
}

function toggleDescribe(bounds) {
  if (describeWindow?.isVisible()) { describeWindow.hide(); return; }
  // Pressing the icon takes focus from the open window and hides it before the click arrives; that click meant close.
  if (Date.now() - describeHiddenAt < 300) return;
  showDescribe(bounds);
}

function appStatus() {
  return {
    // Keep dormant Echo360 out of the app.
    sites: Object.values(SITES).filter(({ id }) => id !== 'echo').map(({ id, title }) => ({
      id, title, auth: sessions.status(id), health: health[id], syncing: running[id] > 0,
    })),
  };
}

const publishStatus = () => send('app:status', appStatus());

function setHealth(id, patch) {
  health = { ...health, [id]: { ...health[id], ...patch } };
  publishStatus();
  replicator?.notifyChange();
  saveHealthSoon();
}

// Last run times survive a restart, so /status after a reboot says when each source last worked, not "never".
// Standby is recomputed each run and is not kept.
const HEALTH_FILE = 'sync-health.json';
const HEALTH_SAVE_DELAY_MS = 2000;
let healthTimer = null;
const timeOrNull = (value) => (Number.isFinite(value) && value > 0 ? value : null);

function saveHealthSoon() {
  if (smokeTest || healthTimer) return;
  healthTimer = setTimeout(() => {
    healthTimer = null;
    const kept = Object.fromEntries(Object.entries(health).map(([id, entry]) => [id, { lastOkAt: entry.lastOkAt, lastAttemptAt: entry.lastAttemptAt, lastError: entry.lastError }]));
    const file = path.join(app.getPath('userData'), HEALTH_FILE);
    const temporary = `${file}.${process.pid}.tmp`;
    fs.promises.writeFile(temporary, JSON.stringify(kept), { mode: 0o600 })
      .then(() => fs.promises.rename(temporary, file))
      .catch((error) => log(`Could not save sync health: ${error.message}`, 'error'));
  }, HEALTH_SAVE_DELAY_MS);
}

function loadHealth() {
  let saved;
  try { saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), HEALTH_FILE), 'utf8')); } catch { return; }
  if (!saved || typeof saved !== 'object') return;
  for (const id of Object.keys(SITES)) {
    const entry = saved[id];
    if (!entry || typeof entry !== 'object') continue;
    health = { ...health, [id]: { ...health[id], lastOkAt: timeOrNull(entry.lastOkAt), lastAttemptAt: timeOrNull(entry.lastAttemptAt), lastError: typeof entry.lastError === 'string' ? entry.lastError.slice(0, 400) : '' } };
  }
}

// Per-site health in the replica's shape: ISO times and an auth word from the fixed list.
const isoOrNull = (ms) => (ms ? new Date(ms).toISOString() : null);
function localHealth() {
  return Object.fromEntries(Object.keys(SITES).map((id) => {
    const state = sessions?.status(id).state;
    return [id, {
      lastOkAt: isoOrNull(health[id].lastOkAt), lastAttemptAt: isoOrNull(health[id].lastAttemptAt),
      lastError: health[id].lastError, auth: AUTH_STATES.includes(state) ? state : 'unknown',
      enabled: siteEnabled(id), running: running[id] > 0, standby: health[id].standby === true,
    }];
  }));
}

function siteEnabled(id) { return Boolean(settings.enabled[id]) && id !== 'echo'; }
const deviceInfo = () => ({ id: deviceId, name: settings.link.name, platform: process.platform });

const linkState = () => buildLinkState({ settings, hasToken: linkHasToken, status: replicator?.status(), peers: replicator?.peers() ?? [] });
const publishLink = () => send('app:link', linkState());

// Starts, restarts or stops the link to the other devices to match the settings and the saved token.
// One change at a time, so a token save and a settings save cannot start two replicators.
let linkRun = Promise.resolve();
function applyLink() {
  linkRun = linkRun.then(startLink).catch((error) => log(`Link: ${error.message}`, 'error')).finally(publishLink);
  return linkRun;
}

async function startLink() {
  const previous = replicator;
  replicator = null;
  replicaRemote = null;
  // The old link finishes the cycle it is in before a new one starts, so two never write at once.
  if (previous) await previous.stop();
  linkHasToken = await linkControl.hasToken();
  if (shuttingDown) return;
  const wasRunning = Boolean(previous);
  if (smokeTest || !settings.link.enabled) { if (wasRunning) log('Link to your other devices is off.'); return; }
  if (!linkHasToken) { log('Link is on, but no GitHub token is saved.'); return; }
  const [owner, repo] = settings.link.repo.split('/');
  const handled = handledFile(path.join(app.getPath('userData'), 'link-requests.json'));
  // The hourly cap on sign-ins for other computers outlives a restart.
  const signIns = handledFile(path.join(app.getPath('userData'), 'link-sign-ins.json'));
  replicaRemote = createGithubRemote({ fetch: globalThis.fetch, getToken: linkControl.getToken, owner, repo });
  replicator = createReplicator({
    board, notices, deviceId, getInfo: () => ({ name: settings.link.name, platform: process.platform }),
    remote: replicaRemote,
    getLocal: () => ({ health: localHealth(), banner: mfaBanner }),
    onApplied: (changedIds, { orphanedEventIds = [] } = {}) => { void afterCardChanges(changedIds, orphanedEventIds); },
    onNotices: () => publishNotices(),
    onRequest: createRequestHandler({
      sites: SITES, isEnabled: siteEnabled,
      signInForPeer: (site) => sessions.signInForPeer(site), runNow: (site) => siteEnabled(site) && scheduler.runNow(site), log,
    }),
    loadHandled: handled.load, saveHandled: handled.save,
    loadSignIns: signIns.load, saveSignIns: signIns.save,
    log,
  });
  replicator.onChange(publishLink);
  linkStartedAt = Date.now();
  void replicator.start();
  log('Link to your other devices is on.');
}

// A request that gets no answer must fail, not hang the whole site's sync. Only the wait for the response is capped,
// so a large file on a slow link keeps downloading.
const FETCH_TIMEOUT_MS = 2 * 60 * 1000;
const netFetch = createNetFetch(net);
async function fetchWithinTimeout(partitionName, url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
  try { return await netFetch(hidden.partitionSession(partitionName), url, { ...init, signal }); } finally { clearTimeout(timer); }
}

function readSignInIdentity(site) {
  return site === 'loncapa'
    ? { email: settings.loncapaUser, domain: settings.loncapaDomain }
    : { email: settings.macId ? `${settings.macId}@mcmaster.ca` : '' };
}

const interactiveSignIn = attachInteractive(async (site) => ({
  ...readSignInIdentity(site),
  password: await store.loadPassword(site === 'loncapa' ? 'loncapa' : 'mcmaster').catch(() => ''),
}));

async function saveSignInPassword(account, password) {
  await store.savePassword(account, password);
  log(`Saved your ${account === 'loncapa' ? 'LON-CAPA' : 'McMaster'} password to the Keychain.`, 'success');
}

function createSessions({ rejected, backoff, pending }) {
  sessions = createSessionManager({
    createHiddenWindow: (options) => hidden.createSignInWindow({ ...options, title: `Sign in to ${SITES[options.site].title}` }),
    fetchFn: fetchWithinTimeout,
    getCredentials: interactiveSignIn.getCredentials,
    notify: (title, body) => { if (Notification.isSupported()) new Notification({ title, body }).show(); },
    isEnabled: (id) => connecting.has(id) || siteEnabled(id),
    isSyncOnly: (id) => id === 'childsmath' || id === 'loncapa',
    // A sync in progress already uses the session and notices it ending; probing beside it could disturb it.
    isBusy: (id) => running[id] > 0,
    // A rejected password stays blocked across restarts until a new one is saved; Sign in then shows the window.
    rejected,
    saveRejected: (blocked) => store.saveSignInBlocks(blocked),
    // So does the wait before the next automatic sign-in after a failure.
    backoff,
    saveBackoff: (entries) => store.saveSignInBackoff(entries),
    // Saved before every password fill, so a quit, crash or reboot mid-run never leads to a resubmission.
    pending,
    savePending: (markers) => store.saveSignInPending(markers),
    log,
  });
  sessions.onChange(() => {
    publishStatus();
    // A phone approval waiting here goes into the replica, so the other computers show the number and poll faster.
    mfaBanner = nextBanner(mfaBanner, Object.keys(SITES).map((site) => ({ site, ...sessions.status(site) })));
    replicator?.notifyChange();
  });
}

// Every sync starts here. A false from ensure() is either "offline" or "needs you"; the error says which.
async function requireSession(id) {
  if (await sessions.ensure(id, { automatic: true })) return;
  throw signInProblem(id, sessions.status(id));
}

const COURSES_FILE = path.join(__dirname, '..', 'config', 'courses.json');
let avenueEnrolments = [];

// The course folder is a setting of each computer; the file's own root is only the fallback.
// A courses.json in the app data folder replaces the bundled one, for pinning Echo360 sections and folder names by hand.
const loadConfig = () => {
  const userFile = path.join(app.getPath('userData'), 'courses.json');
  const config = JSON.parse(fs.readFileSync(fs.existsSync(userFile) ? userFile : COURSES_FILE, 'utf8'));
  return { ...config, root: settings?.courseRoot || config.root, avenueCourses: settings?.avenueCourses,
    calendarDestination: settings?.appleCalendarDestination };
};
const courseConfig = () => ({
  ...loadConfig(), knownCourses: avenueEnrolments, followedCourseApps: settings?.followedCourseApps,
});

function publishBoard() {
  send('app:board', board.lanes());
  publishWidget();
}

// The desktop widget reads this file from the App Group; a build without a widget has no group id and skips it.
// Cards slide into the Next 7 days with time alone, so the file is also refreshed on a timer.
const WIDGET_REFRESH_MS = 15 * 60_000;
const widgetGroup = isMac && app.isPackaged ? readGroupId(process.resourcesPath) : null;
// A burst of changes (a sync, the replicator) becomes one write, and writes never overlap, so an older snapshot cannot land last.
const WIDGET_DEBOUNCE_MS = 1500;
let widgetTimer = null;
let widgetWriting = false;
let widgetAgain = false;
function publishWidget() {
  if (!widgetGroup) return;
  clearTimeout(widgetTimer);
  widgetTimer = setTimeout(flushWidget, WIDGET_DEBOUNCE_MS);
  widgetTimer.unref();
}
async function flushWidget() {
  if (widgetWriting) { widgetAgain = true; return; }
  widgetWriting = true;
  try { await publishSnapshot(process.resourcesPath, widgetGroup, buildSnapshot(board.list())); }
  catch (error) { log(`Widget: ${error.message}`, 'error'); }
  finally {
    widgetWriting = false;
    if (widgetAgain) { widgetAgain = false; publishWidget(); }
  }
}

// Cards that arrived or moved get their calendar events; a calendar problem is logged, never fatal.
// Sync jobs, the API and the window can all report changes at once; one pass at a time keeps a card from getting two events.
// `orphanedEventIds` are events of cards folded into another that already had one (a key clash between computers).
let calendarPass = null;
const pendingCalendarCards = new Set();
function afterCardChanges(changedIds, orphanedEventIds = []) {
  // A board or calendar problem is logged here and never fails the sync that reported the change.
  const apply = () => applyCardChanges(changedIds, orphanedEventIds);
  const pass = (calendarPass ? calendarPass.then(apply) : apply()).catch((error) => log(`Board: ${error.message}`, 'error'));
  calendarPass = pass;
  pass.finally(() => { if (calendarPass === pass) calendarPass = null; });
  return pass;
}

async function applyCardChanges(changedIds, orphanedEventIds = []) {
  for (const id of changedIds) pendingCalendarCards.add(id);
  board.archiveStale();
  const orphans = [...orphanedEventIds];
  for (const { kept, dropped, orphanedEventId } of mergeDuplicates(board)) {
    log(`Board: "${dropped.title}" was the same deadline as "${kept.title}", so the two are now one card.`, 'success');
    if (orphanedEventId) orphans.push(orphanedEventId);
  }
  publishBoard();
  replicator?.notifyChange();
  syncCloud(false);
  if (!isMac || !settings.appleCalendar) return;
  for (const eventId of orphans) await calendar.remove(eventId).catch((error) => log(`Calendar: could not remove a duplicate event (${error.message}).`, 'error'));
  try {
    const result = await reconcileCalendar({ board, calendar, config: loadConfig(), changedIds: pendingCalendarCards, log });
    if (!result.stopped && !result.deferred) pendingCalendarCards.clear();
    if (result.created || result.adopted || result.moved) log(`Calendar: ${result.created} added, ${result.adopted} matched an existing event, ${result.moved} moved.`, 'success');
  } catch (error) {
    log(`Calendar: ${error.message}`, 'error');
  }
}

// A previous calendar write may take seconds. Show the committed cards immediately while
// keeping merges and calendar links serialized, so a late event cannot attach to an archived card.
function ticketsAdded(ids) {
  if (calendarPass) publishBoard();
  void afterCardChanges(ids);
}

const visibleNotices = () => notices.list().filter((notice) => notice.status !== 'dismissed').map(({ stamps, sourceKey, ...notice }) => ({
  ...notice, provider: sourceKey.startsWith('teams:') || isTeamsUrl(notice.url) ? 'Teams' : 'Brightspace',
}));
const publishNotices = () => send('app:notices', visibleNotices());

function syncCloud(includeTeams = true, only = null) {
  if (smokeTest || shuttingDown) return;
  for (const { id, name, status, selection } of cloudConnectors?.views() || []) {
    if ((only && id !== only) || status !== 'connected' || !selection.length || (id === 'teams' && !includeTeams)) continue;
    if (cloudChecks.has(id)) {
      if (!includeTeams) cloudPending.add(id);
      continue;
    }
    const task = cloudConnectors.sync(id).catch((error) => log(`${name}: ${error.message}`, 'error'))
      .finally(() => {
        cloudChecks.delete(id);
        if (cloudPending.delete(id)) syncCloud(false, id);
      });
    cloudChecks.set(id, task);
  }
}

function importTeamPosts(posts) {
  if (shuttingDown) return;
  let added = 0;
  let changed = false;
  for (const post of posts) {
    const { change } = notices.upsertFromSource(post);
    if (change === 'created') added++;
    if (change !== 'unchanged') changed = true;
  }
  if (added) log(`${added} new ${added === 1 ? 'post' : 'posts'} from Microsoft Teams.`, 'success', { audience: 'user', category: 'notice' });
  if (changed) { publishNotices(); replicator?.notifyChange(); }
}


// The plain sentence is what the student reads; the technical line stays in the log for finding out why a card changed.
function logCardChange(entry, how, automatic = false) {
  const { card, change } = entry;
  log(`Board: ${change} "${card.title}"${card.course ? ` (${card.course})` : ''} ${how}.`);
  const event = activityEvents.cardEvent(entry, { automatic });
  if (event) log(event.message, event.kind, event);
}

async function takeSourceChanges(changes, label) {
  const created = changes.filter(({ change }) => change === 'created');
  if (created.length >= 5) {
    log(`${created.length} new deadlines from ${label}.`, 'success', {
      audience: 'user', category: 'new', items: created.map((entry) => activityEvents.cardEvent(entry)),
    });
  }
  for (const entry of changes) if (entry.change !== 'created' || created.length < 5) logCardChange(entry, `from ${label}`, entry.automatic);
  await afterCardChanges(changes.map(({ card }) => card.id));
}

async function syncAvenue() {
  await requireSession('avenue');
  const config = loadConfig();
  const result = await runAvenueSync({
    config,
    root: expandHome(config.root),
    manifestFile: path.join(app.getPath('userData'), 'avenue-manifest.json'),
    fetchFn: (url) => sessions.fetch('avenue', url),
    downloads: false,
    log,
    setProgress: (progress) => send('app:sync', { id: 'avenue', ...progress }),
  });
  send('app:sync', { id: 'avenue', phase: 'idle', done: 0, total: 0 });
  log(summarizeAvenue(result), result.failed ? 'error' : 'success');
  avenueEnrolments = result.enrolled;
  await takeSourceChanges(ingestAvenue(board, result.deadlines), 'Brightspace');
  const imported = importAvenueNotices({ sources: result.texts, notices, board });
  const noticeEvent = activityEvents.noticesEvent(imported.added);
  if (noticeEvent) log(noticeEvent.message, noticeEvent.kind, noticeEvent);
  if (imported.changed) { publishNotices(); replicator?.notifyChange(); }
  if (imported.cards.length) await takeSourceChanges(imported.cards, 'Brightspace notices');
}

// The light pass: due dates and submissions only, so cards finish soon after a hand-in. It waits for a full crawl in progress.
async function syncAvenueDeadlines() {
  if (running.avenue > 0) return;
  if (!(await sessions.ensure('avenue', { automatic: true }))) {
    const status = sessions.status('avenue');
    const reason = skipReason(status);
    if (!reason) throw signInProblem('avenue', status);
    deadlineNotes.skip(reason);
    return;
  }
  deadlineNotes.resume();
  const result = await runAvenueDeadlines({ config: loadConfig(), fetchFn: (url) => sessions.fetch('avenue', url), log: () => {} });
  avenueEnrolments = result.enrolled;
  await takeSourceChanges(ingestAvenue(board, result.deadlines), 'Brightspace');
}

async function syncChildsMath() {
  await requireSession('childsmath');
  const result = await runChildsMathSync({
    visit: (url) => hidden.readPage(SITES.childsmath.partition, url, READ_CHILDSMATH_PAGE),
    home: SITES.childsmath.home,
    followed: settings.followedCourseApps.childsmath,
    ledgerFile: path.join(app.getPath('userData'), 'childsmath-items.json'),
    captureDir: path.join(app.getPath('userData'), 'childsmath-captures'),
    log,
  });
  send('app:sync', { id: 'childsmath', phase: 'idle', done: 0, total: 0 });
  log(summarizeChildsMath(result), result.items.length ? 'success' : 'error');
  await takeSourceChanges(ingestChildsMath(board, result.items, { courseOptions: result.courseOptions }), "Child's Math");
}

async function syncLoncapa() {
  await requireSession('loncapa');
  const result = await runLoncapaSync({
    visit: (url) => hidden.readPage(SITES.loncapa.partition, url, READ_LONCAPA_PAGE),
    home: SITES.loncapa.home,
    followed: settings.followedCourseApps.loncapa,
    ledgerFile: path.join(app.getPath('userData'), 'loncapa-items.json'),
    captureDir: path.join(app.getPath('userData'), 'loncapa-captures'),
    log,
  });
  send('app:sync', { id: 'loncapa', phase: 'idle', done: 0, total: 0 });
  log(summarizeLoncapa(result), result.items.length ? 'success' : 'error');
  await takeSourceChanges(ingestLoncapa(board, result.items, { courseOptions: result.courseOptions }), 'LON-CAPA');
}

// Records each attempt's outcome. A session that ends part-way gets one sign-in and one rerun;
// a second failure is reported like any other.
async function tracked(id, run) {
  // Brightspace's full crawl waits for a deadlines pass in progress, sign-in retry included.
  const exclusive = id === 'avenue' ? (task) => avenueLock.run(task) : (task) => task();
  running = { ...running, [id]: running[id] + 1 };
  setHealth(id, { lastAttemptAt: Date.now(), standby: false });
  try {
    await exclusive(() => retryOnExpiry(run, async () => {
      log(`${SITES[id].title}: the session ended during the sync, so it is signing in again.`);
      await requireSession(id);
    }));
    setHealth(id, { lastOkAt: Date.now(), lastError: '' });
  } catch (error) {
    setHealth(id, { lastError: error.message });
    throw error;
  } finally {
    running = { ...running, [id]: Math.max(0, running[id] - 1) };
    publishStatus();
  }
}

// The light pass shares Brightspace's session but keeps out of its health, which belongs to the full sync.
function trackedDeadlines() {
  // Not queued behind a long crawl: the light pass just skips its turn.
  if (running.avenue > 0) return Promise.resolve();
  return avenueLock.run(() => retryOnExpiry(syncAvenueDeadlines, async () => {
    log('Brightspace: the session ended during the deadline check, so it is signing in again.');
    await requireSession('avenue');
  }));
}

const linkIsSettling = () => Boolean(replicator) && !replicator.status().lastPullAt && Date.now() - linkStartedAt < LINK_SETTLE_MS;

// The deadline mode decides a scheduled turn of Child's Math, LON-CAPA and the Brightspace deadline pass; an explicit
// sync request (Sync now, the API, another computer) skips it. A turn skipped for standby is shown in this
// computer's own health, which /status turns into the standby state. The light deadline pass does not mark Brightspace.
function deadlineGate(id) {
  const singleSession = id === 'childsmath' || id === 'loncapa';
  const link = replicator?.status();
  if (singleSession && replicator && (!link?.lastPullAt || link?.state !== 'ok')) return false;
  const decision = decideDeadlineRun({ mode: settings.deadlineMode, jobId: id, peers: replicator?.peers() ?? [], isLinkSettling: linkIsSettling() });
  if (decision === 'wait') return false;
  const isStandby = decision === 'standby';
  if (SITES[id] && (health[id].standby === true) !== isStandby) setHealth(id, { standby: isStandby });
  return decision === 'run';
}

const clearStandby = () => { for (const id of Object.keys(SITES)) if (health[id].standby) setHealth(id, { standby: false }); };

function createScheduling() {
  // Every request inside a job has its own timeout; this is the backstop.
  const job = (id, run, timeoutMinutes) => ({
    id, run: () => tracked(id, run), timeoutMinutes, enabled: () => siteEnabled(id), intervalMinutes: () => settings.intervals[id],
  });
  const deadlineJob = (id, run, timeoutMinutes) => ({
    ...job(id, run, timeoutMinutes),
    shouldRun: () => deadlineGate(id),
    run: async ({ scheduled }) => {
      if (scheduled && replicaRemote) {
        const remote = replicaRemote;
        const reserved = await remote.reserveSource(id, deviceId).catch((error) => {
          log(`Could not reserve the ${id} sync: ${error.message}`, 'error');
          return false;
        });
        if (!reserved || replicaRemote !== remote) {
          setHealth(id, { standby: true });
          return false;
        }
      }
      if (siteEnabled(id)) await tracked(id, run);
    },
  });
  scheduler = createScheduler({
    jobs: [job('avenue', syncAvenue, 6 * 60), {
      id: 'avenueDeadlines', run: trackedDeadlines, timeoutMinutes: 10,
      enabled: () => siteEnabled('avenue'), intervalMinutes: () => settings.intervals.avenueDeadlines,
      shouldRun: () => deadlineGate('avenueDeadlines'),
    }, deadlineJob('childsmath', syncChildsMath, 30), deadlineJob('loncapa', syncLoncapa, 30)],
    onError: (id, error) => {
      // Also covers the watchdog giving up, which never reaches tracked()'s own catch.
      if (!SITES[id]) { log(`Brightspace deadline check stopped: ${error.message}`, 'error'); return; }
      setHealth(id, { lastError: error.message });
      log(`${SITES[id].title} sync stopped: ${error.message}`, 'error', activityEvents.problem(`Couldn’t check ${SITES[id].title}. We’ll try again.`));
      send('app:sync', { id, phase: 'idle', done: 0, total: 0 });
    },
  });
  // Lanes depend on the clock, so refresh them hourly and after sleep even when no sync changes a card.
  const refreshLanes = () => { if (shuttingDown) return; board.archiveStale(); publishBoard(); };
  setInterval(refreshLanes, LANE_REFRESH_MS).unref();
  setInterval(checkReminders, REMINDER_CHECK_MS).unref();
  setTimeout(checkReminders, 15 * 1000).unref();
  // After sleep the sessions are checked straight away, before the jobs that need them.
  powerMonitor.on('resume', () => { refreshLanes(); checkReminders(); if (!smokeTest) void sessions.keepAlive(); void scheduler.wake(); syncCloud(); });
}

// ---- Due-date notifications ----

const REMINDER_CHECK_MS = 60 * 1000;
let reminderSent;
// macOS drops the click handler of a notification that has been garbage-collected, so each is held until it closes.
const liveNotifications = new Set();

function showNotification({ title, body, cardId = null }) {
  if (!Notification.isSupported()) return false;
  const notification = new Notification({ title, body });
  liveNotifications.add(notification);
  const release = () => liveNotifications.delete(notification);
  notification.on('close', release);
  notification.on('failed', release);
  notification.on('click', () => {
    release();
    showWindow();
    if (cardId) send('app:focus-card', cardId);
  });
  notification.show();
  return true;
}

function checkReminders() {
  if (smokeTest || shuttingDown || !settings.notifications.enabled) return;
  try {
    reminderSent ??= createSentStore(path.join(app.getPath('userData'), 'reminders-sent.json'));
    const now = Date.now();
    const { notifications, keys } = dueReminders({ cards: board.list({ status: 'todo' }), sent: reminderSent, now, notifications: settings.notifications });
    if (keys.length === 0) return;
    // Remembered first: a notification that cannot be shown must not be retried every minute.
    if (!reminderSent.add(keys, now)) log('Could not save which reminders were sent, so one may repeat after a restart.', 'error');
    for (const notification of notifications) showNotification(notification);
  } catch (error) {
    log(`Reminders: ${error.message}`, 'error');
  }
}

const NOTIFICATION_SETTINGS = Object.freeze({
  darwin: 'x-apple.systempreferences:com.apple.Notifications-Settings.extension',
  win32: 'ms-settings:notifications',
});

const WINDOW_BACKGROUND = Object.freeze({ light: '#EFEEE5', dark: '#0F0F10' });

// "System" follows macOS; the page's own prefers-color-scheme rules follow this.
function applyTheme() {
  nativeTheme.themeSource = settings.theme;
  for (const ui of [window, describeWindow]) ui?.setBackgroundColor(WINDOW_BACKGROUND[nativeTheme.shouldUseDarkColors ? 'dark' : 'light']);
}

// A login start stays in the tray. macOS says so itself; Windows is told by the argument the login item passes.
function wasStartedHidden() {
  if (process.argv.includes(HIDDEN_ARG)) return true;
  return isMac && app.getLoginItemSettings().wasOpenedAtLogin === true;
}

function applyLoginItem() {
  if (smokeTest || !app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: settings.launchAtLogin, ...(process.platform === 'win32' ? { args: [HIDDEN_ARG] } : {}) });
}

// Stops the computer from suspending the app, so a PC left on keeps syncing overnight.
function applyKeepAwake() {
  const wanted = !smokeTest && settings.keepAwake === true;
  if (wanted && awakeBlockerId === null) awakeBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  if (!wanted && awakeBlockerId !== null) { powerSaveBlocker.stop(awakeBlockerId); awakeBlockerId = null; }
}

async function accountState() {
  const saved = {};
  for (const account of ACCOUNTS) saved[account] = await store.hasPassword(account);
  return saved;
}

function handle(channel, handler) {
  ipcMain.handle(channel, async (event, value) => {
    // Only the app's own UI may call into the main process.
    // The renderer keeps the current page in the hash, so compare without it.
    if (event.senderFrame?.url.split('#')[0] !== UI_URL) return { ok: false, error: 'Blocked.' };
    try { return { ok: true, value: await handler(value) }; }
    catch (error) { return { ok: false, error: error.message || 'Something went wrong.' }; }
  });
}

function siteId(id) {
  if (typeof id !== 'string' || !Object.hasOwn(SITES, id)) throw new Error('Unknown site.');
  return id;
}

// Sync now from the window, and POST /sync/:source from the API.
// The API can answer before scheduling exists during start-up; an early request is dropped, not a crash.
function requestSync(id) {
  if (!scheduler) { log(`${SITES[id]?.title ?? id}: sync request arrived during start-up and was skipped.`, 'info'); return; }
  if (siteEnabled(id)) void scheduler.runNow(id);
}

function registerIPC() {
  handle('app:initial', async () => ({
    settings, events, accounts: await accountState(),
    cards: board.lanes(), notices: visibleNotices(), courses: loadConfig().courses.filter((entry) => entry.calendar).map((entry) => entry.code || entry.folder),
    sites: appStatus().sites, link: linkState(),
    platform: process.platform, cloudConnectors: cloudConnectors.views(),
  }));
  handle('app:save', async (input) => {
    const before = settings;
    await saveSettings(() => input);
    if (!before.appleCalendar && settings.appleCalendar) void afterCardChanges(board.list().map(({ id }) => id));
    if (JSON.stringify(before.link) !== JSON.stringify(settings.link)) applyLink();
    applyLoginItem();
    applyKeepAwake();
    applyTheme();
    if (before.deadlineMode !== settings.deadlineMode) clearStandby();
    publishStatus();
    // A new username may be what a stuck sign-in was waiting for.
    const accountChanged = ['macId', 'loncapaUser', 'loncapaDomain'].some((key) => before[key] !== settings[key]);
    if (accountChanged && !smokeTest) void sessions.keepAlive();
    return settings;
  });
  handle('app:password', async ({ account, password } = {}) => {
    await saveSignInPassword(account, password);
    // Each password belongs to one account: LON-CAPA's, or McMaster's for every other site.
    const ids = Object.keys(SITES).filter((id) => (id === 'loncapa') === (account === 'loncapa'));
    if (!smokeTest) {
      void sessions.unblock(account).then(() => { for (const id of ids) { if (siteEnabled(id)) void scheduler.runNow(id); } });
    }
    return accountState();
  });
  handle('app:forget', async (account) => {
    await store.forgetPassword(account);
    return accountState();
  });
  handle('cloud:connect', async ({ id, credentials } = {}) => {
    const choices = await cloudConnectors.connect(id, credentials);
    syncCloud();
    return choices;
  });
  handle('cloud:connect-calendar', async (id) => {
    const result = await cloudConnectors.connectCalendar(id);
    if (result.publishing) syncCloud(false);
    return result;
  });
  handle('cloud:cancel', (id) => cloudConnectors.cancel(id));
  handle('cloud:choices', (id) => cloudConnectors.choices(id));
  handle('cloud:select', async ({ id, selected } = {}) => {
    const result = await cloudConnectors.select(id, selected);
    syncCloud();
    return result;
  });
  handle('cloud:by-course', async ({ id, on } = {}) => {
    const result = await cloudConnectors.setByCourse(id, on);
    syncCloud(false, id);
    return result;
  });
  handle('cloud:disconnect', (id) => cloudConnectors.disconnect(id));
  handle('cloud:sync', () => syncCloud());
  const courseAppChoices = async (id) => {
    if (!['childsmath', 'loncapa'].includes(id) || !siteEnabled(id)) return [];
    await requireSession(id);
    const site = SITES[id];
    const page = await hidden.readPage(site.partition, site.home, id === 'childsmath' ? READ_CHILDSMATH_PAGE : READ_LONCAPA_PAGE);
    return (id === 'childsmath' ? childsMathChoices : loncapaChoices)(page);
  };
  handle('connector:scopes', courseAppChoices);
  handle('connector:follow', async ({ id, selected } = {}) => {
    if (!['childsmath', 'loncapa'].includes(id) || !siteEnabled(id) || !Array.isArray(selected)) throw new Error('Choose a connected course app.');
    const choices = new Set((await courseAppChoices(id)).map((course) => course.id));
    if (selected.some((course) => !choices.has(course))) throw new Error('One of those courses is no longer available.');
    const value = await saveSettings((current) => ({ followedCourseApps: { ...current.followedCourseApps, [id]: selected } }));
    requestSync(id);
    return value;
  });
  handle('connector:courses', async () => {
    if (!siteEnabled('avenue')) return [];
    await requireSession('avenue');
    return listAvenueCourses((url) => sessions.fetch('avenue', url));
  });
  // The school comes before the sign-in: its server has to answer as Brightspace, and the rest follows from its host.
  handle('connector:school', async (address) => {
    const host = await findBrightspaceHost(address, (url) => fetchWithinTimeout(SITES.avenue.partition, url));
    if (host === settings.brightspaceHost) return settings;
    if (siteEnabled('avenue')) throw new Error('Disconnect Brightspace before changing schools.');
    if (connecting.has('avenue') || running.avenue) throw new Error('Wait for the current check to finish.');
    avenueEnrolments = [];
    // The followed courses belong to the last school.
    return saveSettings(() => ({ brightspaceHost: host, avenueCourses: [] }));
  });
  handle('connector:connect', async ({ id, credentials, interactive } = {}) => {
    const site = siteId(id);
    if (site === 'echo') throw new Error('This connector is unavailable.');
    if (connecting.has(site)) throw new Error('A sign-in is already in progress. Try again when it finishes.');
    connecting.add(site);
    try {
      if (credentials) {
        if (usesOwnPages(site)) throw new Error('Sign in on your school’s own page.');
        const account = accountFor(site);
        const candidate = account === 'loncapa'
          ? { loncapaUser: credentials.username, loncapaDomain: credentials.domain }
          : { macId: credentials.username };
        const { macId, loncapaUser, loncapaDomain } = validateSettings({ ...settings, ...candidate });
        const { password } = credentials;
        if (typeof password !== 'string' || !password || password.length > 256) throw new Error('Enter a password.');
        if (!(account === 'loncapa' ? loncapaUser : macId)) throw new Error('Enter your username.');
        const email = account === 'loncapa' ? loncapaUser : `${macId}@mcmaster.ca`;
        await sessions.connectWithCredentials(site, { email, password, domain: loncapaDomain }, async () => {
          await store.savePassword(account, password);
          await saveSettings(() => account === 'loncapa' ? { loncapaUser, loncapaDomain } : { macId });
        });
      } else if (!await sessions.connect(site, { showWindow: interactive !== true })) {
        if (interactive === true) throw new Error('Could not confirm the connection. Try again.');
        if (usesOwnPages(site)) throw new Error('The sign-in window closed before Brightspace let you in. Try again.');
        throw new Error('Sign-in did not finish. Check your details or open the provider’s sign-in window.');
      }
      await saveSettings((current) => ({ enabled: { ...current.enabled, [site]: true } }));
      if (site !== 'avenue' || settings.avenueCourses?.length || settings.avenueCourses === null) requestSync(site);
      return settings;
    } finally {
      connecting.delete(site);
      publishStatus();
    }
  });
  handle('connector:disconnect', async (id) => {
    const site = siteId(id);
    if (connecting.has(site) || running[site]) throw new Error('Wait for the current check to finish.');
    await saveSettings((current) => ({ enabled: { ...current.enabled, [site]: false } }));
    const shared = Object.values(SITES).some((other) => other.id !== site
      && other.partition === SITES[site].partition && siteEnabled(other.id));
    if (!shared) {
      await store.forgetPassword(site === 'loncapa' ? 'loncapa' : 'mcmaster');
      await hidden.partitionSession(SITES[site].partition).clearStorageData();
    } else {
      const partition = hidden.partitionSession(SITES[site].partition);
      await Promise.all(SITES[site].hosts.map((host) => partition.clearStorageData({ origin: `https://${host}` })));
    }
    publishStatus();
    return settings;
  });
  handle('app:sync', async (id) => { requestSync(siteId(id)); });
  handle('app:status', async () => appStatus());
  // Sign-in can take minutes (a phone approval), so the window gets an answer now and the status pushes later.
  // Both refuse a site that is off in Settings. With a target, the sign-in runs on that linked computer instead.
  handle('app:signin', async ({ site: id, target = null } = {}) => {
    const site = siteId(id);
    if (!siteEnabled(site)) throw new Error('Connect this app first.');
    if (target !== null) {
      const peer = replicator?.peers().find((entry) => entry.deviceId === target);
      if (!peer) throw new Error('That computer is not linked.');
      replicator.request('sign-in', site, peer.deviceId);
      log(`Asked ${peer.name} to sign in to ${SITES[site].title}.`);
      return;
    }
    void sessions.signInNow(site).then((signedIn) => { if (signedIn) requestSync(site); })
      .catch((error) => log(`${SITES[site].title}: ${error.message}`, 'error'));
  });
  handle('app:signin-open', ({ site: id } = {}) => {
    const site = siteId(id);
    // Another school's sign-in cannot be drawn in the panel, so the panel opens the school's own window instead.
    if (usesOwnPages(site)) return { ownPages: true };
    return interactiveSignIn.runner().open(site, {
      readIdentity: readSignInIdentity,
      // Not awaited: unblock's sign-in checks wait on this very run, which is waiting on the save.
      savePassword: async (account, password) => {
        await saveSignInPassword(account, password);
        void sessions.unblock(account).catch((error) => log(`Could not refresh sign-in status: ${error.message}`, 'error'));
      },
      // Called once the site took the password, with { macId } or { loncapaUser } typed in this run.
      saveIdentity: async (patch) => {
        const loginPatch = Object.hasOwn(patch, 'loncapaUser') ? { loncapaUser: patch.loncapaUser } : { macId: patch.macId };
        validateSettings({ ...settings, ...loginPatch });
        await saveSettings(() => loginPatch);
      },
      start: (signal) => signInDriver(hidden.createSignInWindow({
        site, partition: SITES[site].partition, url: SIGN_IN_ENTRY[site] || SITES[site].home,
        title: `Sign in to ${SITES[site].title}`,
      }), signal),
      onStep: (step) => {
        send('app:signin-step', step);
        if (step.step === 'done') {
          if (siteEnabled(site)) requestSync(site);
          void sessions.keepAlive().catch(() => log('Could not refresh sign-in status.', 'error'));
        }
      },
    });
  });
  handle('app:signin-answer', ({ site, attempt, stepId, ...answer } = {}) =>
    interactiveSignIn.runner().answer(siteId(site), attempt, stepId, answer));
  handle('app:signin-cancel', ({ site, attempt } = {}) => {
    if (attempt === undefined) { sessions.closeSignInWindow(siteId(site)); return; }
    interactiveSignIn.runner().cancel(siteId(site), attempt);
  });
  // The token is write-only from the window: it learns hasToken and nothing more. A setup code goes straight to the clipboard.
  handle('app:link-token', async (input) => { await linkControl.saveToken(input); return linkState(); });
  handle('app:link-token-clear', async () => { await linkControl.clearToken(); return linkState(); });
  handle('app:link-code', async () => { clipboard.writeText(await linkControl.setupCode(settings)); });
  handle('app:link-join', async (input) => {
    const repo = await linkControl.join(input, settings);
    await saveSettings((current) => ({ link: { ...current.link, enabled: true, repo } }));
    await applyLink();
    return settings;
  });
  handle('app:link-token-page', () => shell.openExternal(TOKEN_PAGE));
  handle('app:link-check', async (input) => linkControl.check(input, settings));
  handle('app:show-signin', async (id) => { sessions.showSignInWindow(siteId(id)); });
  handle('app:hide-describe', () => { describeWindow?.hide(); });
  handle('board:add', async (input) => {
    const card = board.create(input);
    ticketsAdded([card.id]);
    return board.lanes();
  });
  handle('board:edit', ({ id, changes, previous }) => {
    const card = typeof id === 'string' && board.get(id);
    if (!card) throw new Error('This ticket is no longer on the board.');
    // Only compare fields the person touched. A site refresh may have changed the others.
    const fields = Object.keys(changes);
    if (fields.some((key) => JSON.stringify(previous[key]) !== JSON.stringify(card[key]))) {
      throw new Error('This ticket changed while you were editing. Reopen it to see the latest version.');
    }
    board.patch(id, changes);
    if (fields.some((key) => key !== 'subtasks')) ticketsAdded([id]);
    else {
      publishBoard();
      replicator?.notifyChange();
    }
    return board.lanes();
  });
  // Preview is always local. Only board:add-many writes the preview to the board.
  handle('board:preview', (text) => {
    const courses = [...new Set([...loadConfig().courses.map((entry) => entry.code || entry.folder), ...board.boardCourses()].filter(Boolean))];
    return extractTickets({ provider: 'instant', text, courses });
  });
  handle('board:add-many', async (input) => {
    if (!Array.isArray(input) || !input.length || input.length > MAX_TICKETS) throw new Error(`Add 1 to ${MAX_TICKETS} tickets at a time.`);
    const results = await addTickets(input.map((item) => cleanTicket(item)), (ticket) => board.createImported(ticket));
    const count = (outcome) => results.filter((result) => result.outcome === outcome).length;
    const ids = results.flatMap(({ card }) => card ? [card.id] : []);
    if (ids.length) ticketsAdded(ids);
    return {
      added: count('added'), updated: count('updated'), skipped: count('skipped'), failed: count('failed'),
      error: results.find((result) => result.error)?.error,
    };
  });
  handle('board:done', async (id) => {
    if (typeof id !== 'string') throw new Error('Invalid card.');
    board.markDone(id);
    await afterCardChanges([]);
    return board.lanes();
  });
  handle('board:reopen', async (id) => {
    if (typeof id !== 'string') throw new Error('Invalid card.');
    const card = board.reopen(id);
    await afterCardChanges([card.id]);
    return board.lanes();
  });
  handle('notices:read', async (id) => { notices.markRead(String(id)); replicator?.notifyChange(); return visibleNotices(); });
  handle('notices:dismiss', async (id) => { notices.dismiss(String(id)); replicator?.notifyChange(); return visibleNotices(); });
  handle('notices:dismiss-all', async () => {
    if (notices.dismissAll()) replicator?.notifyChange();
    return visibleNotices();
  });
  // The window cannot navigate on its own, so the link opens in the default browser, for Brightspace addresses only.
  handle('notices:open', async (id) => {
    const url = notices.get(String(id))?.url;
    if (!isTeamsUrl(url) && !isAvenueUrl(url, SITES.avenue.hosts)) throw new Error('That link cannot be opened.');
    await shell.openExternal(url);
    // Opening the announcement counts as reading it.
    notices.markRead(String(id));
    replicator?.notifyChange();
    return visibleNotices();
  });
  handle('notify:test', async () => ({ shown: showNotification({ title: 'Notifications are on', body: 'You will see a reminder like this before work is due.' }) }));
  handle('notify:open-settings', async () => {
    const url = NOTIFICATION_SETTINGS[process.platform];
    if (!url) throw new Error('Open your system notification settings to change this.');
    await shell.openExternal(url);
  });
  handle('calendar:choices', () => calendar.choices());
  handle('calendar:destination', async (input) => {
    if (!isMac) throw new Error('This calendar is available on macOS.');
    let destination = input;
    if (destination === 'new-calendar') {
      await calendar.ensureCalendar('OnTheSamePage');
      destination = 'OnTheSamePage';
    } else if (!(await calendar.choices()).some(({ id }) => id === destination)) {
      throw new Error('Choose a writable calendar.');
    }
    const updated = await saveSettings(() => ({ appleCalendar: true, appleCalendarDestination: destination }));
    void afterCardChanges(board.list().map(({ id }) => id));
    return updated;
  });
  handle('calendar:status', async () => calendar.status());
  handle('calendar:access', async ({ choose = false } = {}) => {
    const granted = await calendar.requestAccess();
    log(granted ? 'Calendar access granted.' : 'Calendar access was not granted. Allow it in System Settings > Privacy & Security > Calendars.', granted ? 'success' : 'error', { audience: 'user', category: granted ? 'done' : 'problem' });
    if (granted && !choose) {
      await saveSettings(() => ({ appleCalendar: true, appleCalendarDestination: settings.appleCalendarDestination || (settings.avenueCourses !== null ? 'OnTheSamePage' : null) }));
      void afterCardChanges(board.list().map(({ id }) => id));
    }
    return calendar.status();
  });
}

// macOS takes a template image so the menu bar can tint it; Windows and Linux take the full-colour mark.
// The @2x file beside each one is picked up by nativeImage on its own.
function trayImage() {
  const name = process.platform === 'darwin' ? 'trayTemplate.png' : 'tray-win.png';
  const image = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'tray', name));
  if (process.platform === 'darwin') image.setTemplateImage(true);
  return image;
}

const TRAY_HINT = 'OnTheSamePage: click to add tickets, right-click for the menu';
const quitFromTray = () => { quitting = true; app.quit(); };

function createTray() {
  const image = trayImage();
  tray = new Tray(image);
  if (image.isEmpty()) tray.setTitle('Mc');
  tray.setToolTip(TRAY_HINT);
  const menu = Menu.buildFromTemplate([
    { label: 'Open OnTheSamePage', click: showWindow },
    { type: 'separator' },
    { label: 'Quit', click: quitFromTray },
  ]);
  // Not setContextMenu: on a Mac that takes over the left click too.
  tray.on('click', (_event, bounds) => toggleDescribe(bounds));
  tray.on('right-click', () => tray.popUpContextMenu(menu));
}

// The installed Mac app shows its icon through a helper; everything else, and a Mac whose helper stops, uses Electron's.
function createIcon() {
  const helped = isMac && startMenuBar({
    resources: process.resourcesPath, tooltip: TRAY_HINT,
    onClick: toggleDescribe, onOpen: showWindow, onQuit: quitFromTray,
    onExit: () => { if (!quitting) { log('The menu bar helper stopped.', 'error'); createTray(); } },
  });
  if (!helped) createTray();
}

// The board lives in the app's data folder; Vega reaches it only through the local API.
async function startBoard() {
  const directory = app.getPath('userData');
  deviceId = getDeviceId(directory);
  board = openBoard(path.join(directory, 'board.db'), { deviceId, getCourseConfig: courseConfig });
  const pageEvidence = new Map();
  for (const [source, label] of [['childsmath', "Child's Math"], ['loncapa', 'LON-CAPA']]) {
    try {
      const ledger = await loadLedger(path.join(directory, `${source}-items.json`), label);
      for (const [key, item] of Object.entries(ledger.items)) pageEvidence.set(`${source}:${key}`, item);
    } catch {
      log(`Board: could not read ${label} page history for subject backfill.`, 'error');
    }
  }
  board.backfillCourses(pageEvidence);
  notices = openNotices(path.join(directory, 'notices.db'), { deviceId });
  if (smokeTest) return;
  boardApi = createBoardApi({
    board, notices, token: loadOrCreateToken(directory), port: settings.apiPort,
    onChange: (card, change) => change === 'created' ? ticketsAdded([card.id]) : afterCardChanges([card.id]),
    onSyncRequest: requestSync, isSourceEnabled: siteEnabled,
    getStatus: () => buildStatus({ device: deviceInfo(), localHealth: localHealth(), peers: replicator?.peers() ?? [] }),
  });
  try { log(`Board API listening on 127.0.0.1:${await boardApi.listen()}.`); }
  catch (error) { log(`Board API could not start on port ${settings.apiPort}: ${error.message}`, 'error'); }
}

function connectorEnvironment() {
  let packaged;
  try { packaged = JSON.parse(fs.readFileSync(path.join(process.resourcesPath || '.', 'connector-clients.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') log('The packaged connector configuration could not be read.', 'error'); }
  return Object.fromEntries(CLIENT_KEYS.map((key) => [key, process.env[key] || packaged?.[key]]));
}

async function createWindow() {
  if (!smokeTest) loadHealth();
  store = new SettingsStore(app.getPath('userData'), safeStorage);
  linkControl = createLinkControl({
    store, log, onTokenChange: () => applyLink(),
    createRemote: (options) => createGithubRemote({ fetch: globalThis.fetch, ...options }),
  });
  activityLog = openActivityLog(path.join(app.getPath('userData'), 'activity.log'));
  events = activityLog.readVisible();
  let settingsError = '';
  try { settings = await store.load(); } catch (error) { settingsError = error.message; settings = validateSettings({}); }
  setBrightspaceHost(settings.brightspaceHost);
  if (store.writeBackError) log(`Settings: the upgraded settings could not be saved (${store.writeBackError}).`, 'error');
  nativeTheme.themeSource = settings.theme;
  const startedHidden = wasStartedHidden();
  window = createUiWindow({
    width: 1240, height: 900, minWidth: 760, minHeight: 560,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 9 } }
      : { icon: path.join(__dirname, '..', 'assets', 'icon.png') }),
    show: !smokeTest && !startedHidden,
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
  // Closing the window keeps syncing in the background; Quit lives in the tray and app menu.
  window.on('close', (event) => { if (!quitting && !smokeTest) { event.preventDefault(); window.hide(); } });
  window.on('closed', () => { window = null; });
  // The site sessions refuse every permission request before anything loads on them.
  for (const site of Object.values(SITES)) hidden.partitionSession(site.partition);
  await startBoard();
  createSessions({ rejected: await store.loadSignInBlocks(), backoff: await store.loadSignInBackoff(), pending: await store.loadSignInPending() });
  createScheduling();
  cloudConnectors = createConnectorService({
    store, secureStorage: safeStorage, env: connectorEnvironment(), fetch: globalThis.fetch, openBrowser: (url) => shell.openExternal(url),
    onChange: () => send('app:cloud', cloudConnectors.views()), onPosts: importTeamPosts, cards: () => board.list(),
  });
  await cloudConnectors.load().catch((error) => log(`Connectors: ${error.message}`, 'error'));
  registerIPC();
  await applyLink();
  await window.loadFile(UI_FILE);
  applyLoginItem();
  applyKeepAwake();
  log('Ready');
  if (!smokeTest) { setInterval(syncCloud, 5 * 60_000).unref(); syncCloud(); publishWidget(); setInterval(publishWidget, WIDGET_REFRESH_MS).unref(); void sessions.start(); void scheduler.start(); if (isMac && settings.appleCalendar) void afterCardChanges(board.list().map(({ id }) => id)); }
  if (settingsError) log(settingsError, 'error');
}

// Quitting waits a moment for the link: a change still on its debounce goes out when the link works,
// and a cycle in flight finishes before the board closes under it (a cycle still running after the cap
// makes no further board changes, see replicator stop()).
const QUIT_LINK_WAIT_MS = 3000;
// Saving a block for a sign-in cut short by the quit; the marker saved before the fill covers a miss.
const QUIT_SIGN_IN_WAIT_MS = 1000;
let shuttingDown = false;
const within = (promise, ms) => Promise.race([Promise.resolve(promise).catch(() => {}), new Promise((resolve) => { setTimeout(resolve, ms).unref(); })]);

async function shutdown() {
  shuttingDown = true;
  scheduler?.stop();
  // One deadline for every wait, so quitting never takes much longer than QUIT_LINK_WAIT_MS.
  const deadline = Date.now() + QUIT_LINK_WAIT_MS;
  const left = () => Math.max(0, deadline - Date.now());
  await within(linkRun, left());
  const link = replicator;
  replicator = null;
  if (link) {
    await within(link.flush(), left());
    await within(link.stop(), left());
  }
  await within(sessions?.stop(), Math.max(left(), QUIT_SIGN_IN_WAIT_MS));
  void boardApi?.close();
  board?.close();
}

app.on('before-quit', (event) => {
  quitting = true;
  event.preventDefault();
  if (shuttingDown) return;
  shutdown()
    .catch((error) => log(`Quit: ${error.message}`, 'error'))
    .finally(() => app.exit(0)); // not app.quit(): a quit that stalls here leaves the app running on a closed board
});
app.on('activate', showWindow);
app.on('window-all-closed', () => { if (smokeTest) app.quit(); });

app.whenReady().then(async () => {
  // The packaged app has no developer tools; a source run keeps the full View menu.
  const viewMenu = app.isPackaged
    ? { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] }
    : { role: 'viewMenu' };
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, viewMenu, { role: 'windowMenu' }]));
  await createWindow();
  if (smokeTest) await require('../scripts/electron-smoke.cjs')(window, app, showDescribe);
  else createIcon();
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
