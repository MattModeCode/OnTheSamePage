'use strict';

// The page scripts run inside the site's page; here they run in a bare context with a stand-in DOM.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createHiddenBrowser, shownWindowAllows, READ_CHILDSMATH_PAGE, READ_LONCAPA_PAGE } = require('../src/hidden-browser.cjs');
const { fillAndSubmit, fillLoncapa } = require('../src/auth/page-scripts.cjs');

function runScript(script, url, selectors = {}) {
  const document = {
    title: ' Page ',
    documentElement: { outerHTML: '<html></html>' },
    querySelector: (selector) => (selectors[selector] ? {} : null),
    querySelectorAll: () => [],
  };
  return vm.runInNewContext(script, { location: new URL(url), document });
}

const LOGOUT = 'a[href*="main_logout.php"]';

test("Child's Math pages report signed out unless they carry the Log Out link on /childsa/", () => {
  const home = 'https://www.childsmath.ca/childsa/forms/main_intro.php';
  assert.equal(runScript(READ_CHILDSMATH_PAGE, home, { [LOGOUT]: true }).signedOut, false);
  assert.equal(runScript(READ_CHILDSMATH_PAGE, 'https://www.childsmath.ca/childsa/forms/1zcStuff/student_admin.php', { [LOGOUT]: true }).signedOut, false);
  assert.equal(runScript(READ_CHILDSMATH_PAGE, home).signedOut, true, 'a stale page without the account menu');
  assert.equal(runScript(READ_CHILDSMATH_PAGE, 'https://www.childsmath.ca/?disconnect=1', { [LOGOUT]: true }).signedOut, true);
  assert.equal(runScript(READ_CHILDSMATH_PAGE, 'https://www.childsmath.ca/childsa/forms/main_login.php', { [LOGOUT]: true }).signedOut, true);
  const page = runScript(READ_CHILDSMATH_PAGE, home, { [LOGOUT]: true });
  assert.equal(page.title, 'Page');
  assert.equal(page.url, home);
});

test('LON-CAPA pages report signed out when the login form is showing', () => {
  const roles = 'https://loncapa.physics.mcmaster.ca/adm/roles';
  assert.equal(runScript(READ_LONCAPA_PAGE, roles, { 'form[name="client"] input[type="password"]': true }).signedOut, true);
  assert.equal(runScript(READ_LONCAPA_PAGE, roles).signedOut, false);
});

// A stand-in for Electron's BrowserWindow and session: enough to drive the handlers hidden-browser installs.
function fakeElectron() {
  const partitions = new Map();
  const windows = [];
  let nextId = 1;
  const session = {
    fromPartition(name) {
      if (!partitions.has(name)) {
        const listeners = {};
        partitions.set(name, {
          name, listeners, handlers: {},
          setPermissionRequestHandler(fn) { this.handlers.request = fn; },
          setPermissionCheckHandler(fn) { this.handlers.check = fn; },
          setDevicePermissionHandler(fn) { this.handlers.device = fn; },
          on(event, fn) { (listeners[event] ||= []).push(fn); },
          webRequest: { listener: null, installs: 0, onBeforeRequest(filter, fn) { this.listener = fn ?? filter; if (this.listener) this.installs += 1; } },
        });
      }
      return partitions.get(name);
    },
  };
  class BrowserWindow {
    constructor(options) {
      this.options = options;
      this.destroyed = false;
      this.events = {};
      const contentsEvents = {};
      this.webContents = {
        id: nextId++, url: 'about:blank', scripts: [], loads: [], events: contentsEvents, openHandler: null,
        on: (event, fn) => { (contentsEvents[event] ||= []).push(fn); },
        setWindowOpenHandler: (fn) => { this.webContents.openHandler = fn; },
        setAudioMuted: () => {},
        getURL: () => this.webContents.url,
        isLoadingMainFrame: () => false,
        executeJavaScript: async (code) => { this.webContents.scripts.push(code); return 'ran'; },
        loadURL: async (url) => { this.webContents.loads.push(url); },
      };
      windows.push(this);
    }
    loadURL(url) { this.webContents.url = url; return Promise.resolve(); }
    on(event, fn) { (this.events[event] ||= []).push(fn); }
    show() { this.shown = true; }
    focus() {}
    destroy() { this.destroyed = true; }
    isDestroyed() { return this.destroyed; }
  }
  return { session, BrowserWindow, partitions, windows };
}

// What a will-navigate handler decides for a URL: true when it lets the page go there.
function navigates(window, url) {
  let prevented = false;
  for (const fn of window.webContents.events['will-navigate']) fn({ preventDefault: () => { prevented = true; } }, url);
  return !prevented;
}

test('partitions refuse permissions and devices, and cancel any download a window starts', () => {
  const electron = fakeElectron();
  const logs = [];
  const browser = createHiddenBrowser({ ...electron, log: (message) => logs.push(message) });
  const partition = browser.partitionSession('persist:mcmaster');
  assert.equal(browser.partitionSession('persist:mcmaster'), partition);
  assert.equal(partition.handlers.device({ deviceType: 'usb' }), false);
  assert.equal(partition.handlers.check(), false);
  let granted = null;
  partition.handlers.request(null, 'media', (value) => { granted = value; });
  assert.equal(granted, false);
  let cancelled = false;
  assert.equal(partition.listeners['will-download'].length, 1, 'installed once');
  partition.listeners['will-download'][0]({ preventDefault: () => { cancelled = true; } }, { getURL: () => 'https://avenue.cllmcmaster.ca/x.pdf' });
  assert.equal(cancelled, true);
  assert.match(logs[0], /avenue\.cllmcmaster\.ca/);
});

test('a hidden sign-in window may pass through any https host; a shown one keeps to the site, McMaster and Microsoft', () => {
  const electron = fakeElectron();
  const browser = createHiddenBrowser(electron);
  const handle = browser.createSignInWindow({ site: 'echo', partition: 'persist:mcmaster', url: 'https://echo360.ca/courses' });
  const [window] = electron.windows;
  assert.equal(navigates(window, 'https://sso.example.org/saml'), true, 'hidden: any https hop');
  assert.equal(navigates(window, 'http://echo360.ca/'), false, 'never plain http');
  handle.show();
  assert.equal(window.shown, true);
  for (const url of ['https://login.echo360.ca/login', 'https://echo360.ca/section/1', 'https://login.microsoftonline.com/x', 'https://login.live.com/', 'https://avenue.mcmaster.ca/login.php']) {
    assert.equal(navigates(window, url), true, url);
  }
  for (const url of ['https://sso.example.org/saml', 'https://example.com/', 'https://mcmaster.ca.example.com/']) assert.equal(navigates(window, url), false, url);
  assert.deepEqual(window.webContents.openHandler({ url: 'https://example.com/' }), { action: 'deny' });
  assert.equal(window.webContents.loads.length, 0, 'a popup off the list is not loaded either');

  assert.equal(shownWindowAllows('childsmath', 'https://www.childsmath.ca/childsa/forms/main_intro.php'), true);
  assert.equal(shownWindowAllows('childsmath', 'https://echo360.ca/'), false, 'another site is off the list');
  assert.equal(shownWindowAllows('loncapa', 'https://loncapa.physics.mcmaster.ca/adm/roles'), true);
  assert.equal(shownWindowAllows('avenue', 'not a url'), false);
});

test('a password script runs only when the window is on the expected host right now', async () => {
  const electron = fakeElectron();
  const logs = [];
  const browser = createHiddenBrowser({ ...electron, log: (message) => logs.push(message) });
  const handle = browser.createSignInWindow({ site: 'avenue', partition: 'persist:mcmaster', url: 'https://login.microsoftonline.com/tenant/saml2' });
  await handle.ready;
  const [window] = electron.windows;
  const fill = () => true;
  assert.equal(await handle.execute(fill, { value: 'pw' }, { host: 'login.microsoftonline.com' }), 'ran');
  window.webContents.url = 'https://evil.example/login.microsoftonline.com';
  assert.equal(await handle.execute(fill, { value: 'pw' }, { host: 'login.microsoftonline.com' }), false);
  window.webContents.url = 'http://login.microsoftonline.com/';
  assert.equal(await handle.execute(fill, { value: 'pw' }, { host: 'login.microsoftonline.com' }), false, 'not over plain http');
  assert.equal(window.webContents.scripts.length, 1, 'the refused scripts never reached the page');
  assert.match(logs[0], /nothing was filled/);
  assert.equal(await handle.execute(fill, {}), 'ran', 'scripts without a password run anywhere');
});

test('a script the window never ran resolves false, so a fill is not taken for a submission', async () => {
  const electron = fakeElectron();
  const browser = createHiddenBrowser(electron);
  const handle = browser.createSignInWindow({ site: 'avenue', partition: 'persist:mcmaster', url: 'https://login.microsoftonline.com/tenant/saml2' });
  await handle.ready;
  const [window] = electron.windows;
  window.webContents.isLoadingMainFrame = () => true;
  assert.equal(await handle.execute(() => true, { value: 'pw' }, { host: 'login.microsoftonline.com' }), false, 'still loading');
  window.webContents.isLoadingMainFrame = () => false;
  window.destroy();
  assert.equal(await handle.execute(() => true, {}), false, 'gone');
  assert.equal(window.webContents.scripts.length, 0);
});

test('the password page scripts check the page host themselves', () => {
  const run = (fn, url, argument) => vm.runInNewContext(`(${fn.toString()})(${JSON.stringify(argument)})`, {
    location: new URL(url),
    document: { querySelector: () => null },
  });
  assert.equal(run(fillAndSubmit, 'https://evil.example/', { selector: 'input', value: 'pw', submit: '#go', host: 'login.microsoftonline.com' }), false);
  assert.equal(run(fillLoncapa, 'https://evil.example/', { username: 'u', password: 'pw', domain: 'd', host: 'loncapa.physics.mcmaster.ca' }), false);
  // On the right host they go on to look for the form (absent here, so still false, but past the host check).
  assert.equal(run(fillLoncapa, 'https://loncapa.physics.mcmaster.ca/adm/roles', { username: 'u', password: 'pw', domain: 'd', host: 'loncapa.physics.mcmaster.ca' }), false);
});

test('findPlaylist calls on one partition take turns, so neither loses its request listener', async () => {
  const electron = fakeElectron();
  const browser = createHiddenBrowser(electron);
  const first = browser.findPlaylist('persist:mcmaster', { lessonId: 'a' });
  const second = browser.findPlaylist('persist:mcmaster', { lessonId: 'b' });
  await new Promise((resolve) => setImmediate(resolve));
  const partition = electron.partitions.get('persist:mcmaster');
  const request = (url) => new Promise((resolve) => partition.webRequest.listener({ url }, resolve));
  assert.equal(electron.windows.length, 1, 'the second waits for the first');
  assert.deepEqual(await request('https://cdn.example/a.m3u8'), {});
  assert.equal(await first, 'https://cdn.example/a.m3u8');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(electron.windows.length, 2);
  assert.equal(electron.windows[0].destroyed, true);
  await request('https://cdn.example/b.m3u8');
  assert.equal(await second, 'https://cdn.example/b.m3u8');
  assert.equal(partition.webRequest.listener, null, 'removed when done');
});
