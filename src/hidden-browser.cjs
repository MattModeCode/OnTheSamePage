'use strict';

// The app's only browser windows besides its own UI: page readers, the Echo360 player sniffer and the
// sign-in windows. None is ever shown, except a sign-in window the person asks to see. Electron is
// injected so main.cjs stays thin.

const { SITES, onSite, navigationAllowed, usesOwnPages } = require('./sites.cjs');

// Where a sign-in window the person can see may go: the site itself, McMaster, and Microsoft's sign-in pages.
// Another school's sign-in can pass through any host, so its window may load any https page.
// Only top-level navigation is checked, so the pages' scripts and styles from asset hosts still load.
const MICROSOFT_LOGIN_HOSTS = Object.freeze(['login.microsoftonline.com', 'login.microsoft.com', 'login.live.com']);

const PAGE_SETTLE_MS = 800;
const PAGE_LOAD_TIMEOUT_MS = 60 * 1000;
const SNIFF_TIMEOUT_MS = 45 * 1000;

const READ_PAGE = `(() => ({
  url: location.href,
  title: document.title.trim(),
  rows: [...document.querySelectorAll('tr')].map((row) => [...row.children].map((cell) => cell.innerText)),
  links: [...document.querySelectorAll('a[href]')].map((link) => ({ text: link.innerText.trim(), href: link.href })),
  html: document.documentElement.outerHTML,
}))()`;

// Every signed-in Child's Math page carries the account menu's Log Out link; a lapsed session lands
// off /childsa/ (on /?disconnect=1) or on the login page, which still look like ordinary pages.
const READ_CHILDSMATH_PAGE = `(() => ({
  url: location.href,
  title: document.title.trim(),
  heading: document.querySelector('h1')?.innerText.trim() || '',
  signedOut: !/(^|\\.)childsmath\\.ca$/.test(location.hostname) || !location.pathname.startsWith('/childsa/')
    || location.pathname.endsWith('/main_login.php') || !document.querySelector('a[href*="main_logout.php"]'),
  rows: [...document.querySelectorAll('tr')].map((row) => [...row.children].map((cell) => cell.innerText)),
  links: [...document.querySelectorAll('a[href]')].map((link) => ({ text: link.innerText.trim(), href: link.href })),
  html: document.documentElement.outerHTML,
}))()`;

// LON-CAPA rows keep the resource's own link text, so the title never has to be guessed from the cells.
const READ_LONCAPA_PAGE = `(() => ({
  url: location.href,
  title: document.title.trim(),
  heading: document.querySelector('h1')?.innerText.trim() || '',
  signedOut: Boolean(document.querySelector('form[name="client"] input[type="password"]')),
  rows: [...document.querySelectorAll('tr')].map((row) => ({
    cells: [...row.children].map((cell) => cell.innerText),
    link: row.querySelector('a[href*="/res/"], a[href*="symb="], a[href*="/uploaded/"]')?.innerText.trim() || '',
    icons: [...row.querySelectorAll('img[src]')].map((image) => image.getAttribute('src').split(/[?#]/)[0].split('/').pop()),
  })),
  links: [...document.querySelectorAll('a[href]')].map((link) => ({ text: link.innerText.trim(), href: link.href })),
  html: document.documentElement.outerHTML,
}))()`;

function shownWindowAllows(site, url) {
  if (!navigationAllowed(url)) return false;
  if (usesOwnPages(site)) return true;
  const { hostname } = new URL(url);
  if (MICROSOFT_LOGIN_HOSTS.includes(hostname) || hostname === 'mcmaster.ca' || hostname.endsWith('.mcmaster.ca')) return true;
  return Boolean(SITES[site]) && onSite(SITES[site], url);
}

// True when the URL is https on exactly `host`.
function isOnHost(url, host) {
  try { const parsed = new URL(url); return parsed.protocol === 'https:' && parsed.hostname === host; } catch { return false; }
}

const withTimeout = (promise, ms, message) => {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); timer.unref?.(); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
};

function createHiddenBrowser({ BrowserWindow, session, log = () => {} }) {
  const hardened = new Set();
  const sniffing = new Map(); // partition -> the findPlaylist in progress; one at a time per partition

  // None of these sites needs camera, microphone, location, devices or notifications, and no page here
  // downloads through the window: Brightspace files come through session.fetch and Echo360 video through ffmpeg,
  // neither of which raises will-download. Set once per partition, before any window uses it.
  function partitionSession(name) {
    const partition = session.fromPartition(name);
    if (!hardened.has(name)) {
      partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      partition.setPermissionCheckHandler(() => false);
      partition.setDevicePermissionHandler(() => false);
      partition.on('will-download', (event, item) => {
        event.preventDefault();
        log(`Blocked a download in a background window (${hostOf(item?.getURL?.())}).`, 'error');
      });
      hardened.add(name);
    }
    return partition;
  }

  // Sign-in passes through hosts that can't be listed in advance, so a hidden window may load any https page.
  // `allows` narrows that, such as for a window the person can see.
  function guard(contents, allows = navigationAllowed) {
    const block = (event, url) => {
      if (allows(url)) return;
      event.preventDefault();
      if (navigationAllowed(url)) log(`A sign-in window was kept off ${hostOf(url)}.`, 'error');
    };
    contents.on('will-navigate', block);
    contents.on('will-redirect', block);
    // Sign-in popups and "open in new window" links stay inside the same window.
    contents.setWindowOpenHandler(({ url }) => {
      if (allows(url)) void contents.loadURL(url).catch(() => {});
      return { action: 'deny' };
    });
  }

  function hiddenWindow(partitionName, options = {}, allows) {
    const window = new BrowserWindow({
      show: false, width: 1100, height: 820, ...options,
      webPreferences: {
        session: partitionSession(partitionName), sandbox: true, contextIsolation: true, nodeIntegration: false,
        // Chromium throttles timers in hidden windows, and sign-in pages depend on them.
        backgroundThrottling: false,
      },
    });
    guard(window.webContents, allows);
    return window;
  }

  // Loads a page in a hidden window on the signed-in session and runs a read script on it.
  async function readPage(partitionName, url, script = READ_PAGE) {
    const reader = hiddenWindow(partitionName);
    try {
      await withTimeout(reader.loadURL(url), PAGE_LOAD_TIMEOUT_MS, `${url} did not load`);
      await new Promise((resolve) => setTimeout(resolve, PAGE_SETTLE_MS));
      return await withTimeout(reader.webContents.executeJavaScript(script), PAGE_LOAD_TIMEOUT_MS, `${url} did not respond`);
    } finally {
      reader.destroy();
    }
  }

  // Opens a lecture's player in a hidden window and returns the first HLS playlist it asks for.
  // Echo360 does not always list streams in its API, but the player always has to fetch one.
  // A session has a single onBeforeRequest listener, so calls on one partition take turns.
  function findPlaylist(partitionName, lecture) {
    const previous = sniffing.get(partitionName) || Promise.resolve();
    const turn = previous.then(() => sniffPlaylist(partitionName, lecture));
    const settled = turn.catch(() => {});
    sniffing.set(partitionName, settled);
    void settled.then(() => { if (sniffing.get(partitionName) === settled) sniffing.delete(partitionName); });
    return turn;
  }

  async function sniffPlaylist(partitionName, lecture) {
    const partition = partitionSession(partitionName);
    const player = hiddenWindow(partitionName, { width: 1280, height: 720 });
    player.webContents.setAudioMuted(true);
    try {
      return await new Promise((resolve) => {
        const finish = (url) => { clearTimeout(timer); clearInterval(nudge); resolve(url); };
        const timer = setTimeout(() => finish(null), SNIFF_TIMEOUT_MS);
        const nudge = setInterval(() => { player.webContents.executeJavaScript("document.querySelector('video')?.play()").catch(() => {}); }, 2000);
        partition.webRequest.onBeforeRequest({ urls: ['*://*/*.m3u8*'] }, (details, callback) => { callback({}); finish(details.url); });
        player.loadURL(`https://echo360.ca/lesson/${encodeURIComponent(lecture.lessonId)}/classroom`).catch(() => finish(null));
      });
    } finally {
      partition.webRequest.onBeforeRequest(null);
      player.destroy();
    }
  }

  // The window SignIn drives, in the shape session-manager.cjs expects.
  function createSignInWindow({ site, partition, url, title }) {
    let shown = false;
    const allows = (target) => (shown ? shownWindowAllows(site, target) : navigationAllowed(target));
    const window = hiddenWindow(partition, { title: title || `Sign in to ${site}` }, allows);
    const contents = window.webContents;
    const closedListeners = new Set();
    window.on('closed', () => { for (const listener of closedListeners) listener(); });
    return {
      ready: window.loadURL(url).catch(() => {}),
      // With `host`, the script (one that carries a password) runs only if the page is on that host right now.
      // false means the script never ran (gone, still loading, wrong host), so nothing was typed.
      execute(fn, argument, { host } = {}) {
        if (window.isDestroyed() || contents.isLoadingMainFrame()) return Promise.resolve(false);
        if (host && !isOnHost(contents.getURL(), host)) {
          log(`Sign-in for ${site}: the page left ${host}, so nothing was filled.`, 'error');
          return Promise.resolve(false);
        }
        return contents.executeJavaScript(`(${fn.toString()})(${JSON.stringify(argument ?? null)})`, true);
      },
      navigate: (target) => (window.isDestroyed() ? Promise.resolve() : contents.loadURL(target).catch(() => {})),
      show() { if (!window.isDestroyed()) { shown = true; window.show(); window.focus(); } },
      destroy() { if (!window.isDestroyed()) window.destroy(); },
      isDestroyed: () => window.isDestroyed(),
      onClosed(listener) { closedListeners.add(listener); },
      // did-navigate too: a school's home page can take a long time to finish loading, or never do.
      onLoaded(listener) { for (const event of ['did-navigate', 'did-finish-load']) contents.on(event, () => listener(contents.getURL())); },
    };
  }

  return { readPage, findPlaylist, createSignInWindow, partitionSession };
}

function hostOf(url) {
  try { return new URL(url).hostname || 'unknown host'; } catch { return 'unknown host'; }
}

module.exports = { createHiddenBrowser, shownWindowAllows, READ_PAGE, READ_CHILDSMATH_PAGE, READ_LONCAPA_PAGE };
