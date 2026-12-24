'use strict';

// Every school other than McMaster: finding its Brightspace, and signing in on its own pages.
const test = require('node:test');
const assert = require('node:assert/strict');
const { findBrightspaceHost } = require('../src/brightspace.cjs');
const { SITES, AVENUE_HOST, setBrightspaceHost, usesOwnPages, accountFor, onSite } = require('../src/sites.cjs');
const { migrateSettings, validateSettings } = require('../src/config.cjs');
const { classify, probeUrl, isLoginUrl } = require('../src/session/probe.cjs');
const { shownWindowAllows } = require('../src/hidden-browser.cjs');
const { createSessionManager } = require('../src/session/session-manager.cjs');
const { runAvenueSync } = require('../src/sync/avenue/sync.cjs');

const SCHOOL = 'learn.school.edu';
const VERSIONS = [{ ProductCode: 'lp', LatestVersion: '1.65' }, { ProductCode: 'le', LatestVersion: '1.101' }];
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const at = (host, t) => { setBrightspaceHost(host); t.after(() => setBrightspaceHost('')); };

// `sites` are the hosts that run Brightspace; `forwards` sends a host (or one exact URL) somewhere else.
function web({ sites = [], forwards = {} }) {
  const asked = [];
  const fetchFn = async (url) => {
    asked.push(url);
    const { hostname, pathname } = new URL(url);
    const target = forwards[url] || (forwards[hostname] ? `https://${forwards[hostname]}${pathname}` : url);
    const landed = new URL(target);
    if (landed.hostname === 'offline.edu') throw new Error('ENOTFOUND');
    const api = sites.includes(landed.hostname) && landed.pathname === '/d2l/api/versions/';
    const response = new Response(api ? JSON.stringify(VERSIONS) : '<html></html>', { status: 200 });
    Object.defineProperty(response, 'url', { value: target });
    return response;
  };
  return { asked, fetchFn };
}

test('a school is found from an address typed or pasted in any form', async () => {
  const { fetchFn, asked } = web({ sites: [SCHOOL] });
  for (const input of [SCHOOL, ` ${SCHOOL.toUpperCase()} `, `https://${SCHOOL}`, `http://${SCHOOL}/d2l/home/123?ticket=secret`, `${SCHOOL}/d2l/login`]) {
    assert.equal(await findBrightspaceHost(input, fetchFn), SCHOOL, input);
  }
  assert.ok(asked.every((url) => url.startsWith('https://') && !url.includes('secret')));
});

test('an address that forwards leads to the Brightspace behind it', async () => {
  const moved = web({ sites: ['www.school.ca'], forwards: { 'school.ca': 'www.school.ca' } });
  assert.equal(await findBrightspaceHost('school.ca', moved.fetchFn), 'www.school.ca', 'every page forwards');
  const front = web({ sites: [SCHOOL], forwards: { 'https://mycourses.edu/': `https://${SCHOOL}/d2l/login` } });
  assert.equal(await findBrightspaceHost('mycourses.edu', front.fetchFn), SCHOOL, 'only the front page forwards');
});

test('both McMaster addresses lead to Avenue without a request', async () => {
  assert.equal(await findBrightspaceHost('https://avenue.mcmaster.ca/', () => assert.fail('no request')), AVENUE_HOST);
  assert.equal(await findBrightspaceHost(AVENUE_HOST, web({ sites: [AVENUE_HOST] }).fetchFn), AVENUE_HOST);
});

test('an address that is not Brightspace says so, and junk is never requested', async () => {
  await assert.rejects(findBrightspaceHost('canvas.edu', web({}).fetchFn), /canvas\.edu is not a Brightspace site/);
  await assert.rejects(findBrightspaceHost('offline.edu', web({}).fetchFn), /Could not reach offline\.edu/);
  for (const input of ['', 'my school', 'localhost', '127.0.0.1', 'https://[::1]/', 'file:///etc/passwd', 'javascript:alert(1)', null]) {
    await assert.rejects(findBrightspaceHost(input, () => assert.fail(`requested ${input}`)), /Brightspace address/, String(input));
  }
});

test('settings keep McMaster for people who use it and ask everyone else for their school', () => {
  const load = (raw) => validateSettings(migrateSettings(raw)).brightspaceHost;
  assert.equal(load({ schema: 4, macId: 'student1', enabled: { avenue: true } }), AVENUE_HOST);
  assert.equal(load({ schema: 4, macId: 'student1', enabled: { avenue: false } }), AVENUE_HOST);
  assert.equal(load({ schema: 4, enabled: { avenue: false } }), '', 'never got in');
  assert.equal(load({ schema: 5, brightspaceHost: SCHOOL }), SCHOOL);
  assert.equal(validateSettings({}).brightspaceHost, '');
  assert.throws(() => validateSettings({ brightspaceHost: 'https://x.edu/path' }), /Brightspace address/);
});

test('the site, its probe and its sign-in window follow the chosen school', (t) => {
  assert.equal(usesOwnPages('avenue'), false);
  assert.equal(accountFor('avenue'), 'mcmaster');
  assert.equal(shownWindowAllows('avenue', 'https://school.okta.com/login'), false, 'Avenue keeps its narrow list');
  at(SCHOOL, t);
  assert.equal(SITES.avenue.home, `https://${SCHOOL}/d2l/home`);
  assert.equal(probeUrl('avenue'), `https://${SCHOOL}/d2l/api/lp/1.63/users/whoami`);
  assert.equal(onSite(SITES.avenue, `https://${AVENUE_HOST}/d2l/home`), false);
  assert.equal(accountFor('avenue'), 'brightspace', 'McMaster’s password and blocks stay out of it');
  assert.equal(accountFor('childsmath'), 'mcmaster');
  assert.equal(shownWindowAllows('avenue', 'https://school.okta.com/login'), true);
  assert.equal(shownWindowAllows('avenue', 'http://school.okta.com/login'), false);
  assert.equal(shownWindowAllows('childsmath', 'https://school.okta.com/login'), false);
  assert.equal(isLoginUrl(`https://${SCHOOL}/d2l/login?target=x`), true);
  const json = { status: 200, contentType: 'application/json', body: '{"Identifier":"1"}' };
  assert.equal(classify('avenue', { ...json, url: probeUrl('avenue') }), 'signed-in');
  assert.equal(classify('avenue', { ...json, url: `https://${AVENUE_HOST}/d2l/api/lp/1.63/users/whoami` }), 'unknown');
  assert.equal(classify('avenue', { status: 403, url: probeUrl('avenue'), contentType: 'text/html', body: '' }), 'signed-out');
});

// A school whose server answers `state.in`, with windows the test drives by hand.
function school({ now = new Date(2026, 10, 16, 12, 0).getTime(), onSleep = () => {} } = {}) {
  const state = { in: false, offline: false, gate: null };
  const windows = [];
  const logs = [];
  let clock = now;
  const manager = createSessionManager({
    fetchFn: async (_partition, url) => {
      const answer = state.in;
      await state.gate;
      if (state.offline) throw new Error('ENOTFOUND');
      return { ok: answer, status: answer ? 200 : 403, url, headers: { get: () => (answer ? 'application/json' : 'text/html') }, text: async () => (answer ? '{"Identifier":"1"}' : '') };
    },
    createHiddenWindow: ({ url }) => {
      const entry = { url, shown: false, destroyed: false, closed: [], loaded: [], scripts: 0 };
      windows.push(entry);
      return {
        ready: Promise.resolve(),
        execute: async () => { entry.scripts += 1; return false; },
        navigate: async () => {},
        show: () => { entry.shown = true; },
        destroy: () => { if (entry.destroyed) return; entry.destroyed = true; for (const listener of entry.closed) listener(); },
        isDestroyed: () => entry.destroyed,
        onClosed: (listener) => entry.closed.push(listener),
        onLoaded: (listener) => entry.loaded.push(listener),
      };
    },
    getCredentials: async () => assert.fail('no saved password is read for another school'),
    now: () => clock, sleep: async (ms) => { clock += ms; onSleep(state); }, setTimer: () => 1, clearTimer: () => {},
    isEnabled: (site) => site === 'avenue', log: (message) => logs.push(message),
  });
  const load = (url) => { for (const listener of windows.at(-1).loaded) listener(url); };
  return { manager, state, windows, logs, load };
}

test('signing in on the school’s own page finishes when the server says so, not when the page looks right', async (t) => {
  at(SCHOOL, t);
  const w = school();
  const connected = w.manager.connect('avenue');
  await settle();
  assert.equal(w.windows[0].url, `https://${SCHOOL}/d2l/home`);
  assert.equal(w.windows[0].shown, true);
  w.load(`https://${SCHOOL}/d2l/home`);
  await settle();
  assert.equal(w.windows[0].destroyed, false, 'Brightspace serves /d2l/home to signed-out visitors too');
  w.load('https://sso.school.edu/idp/profile');
  w.state.in = true;
  w.load(`https://${SCHOOL}/d2l/home`);
  assert.equal(await connected, true);
  assert.equal(w.windows[0].destroyed, true);
  assert.equal(w.manager.status('avenue').state, 'signed-in');
  assert.equal(w.windows[0].scripts, 0, 'nothing is typed or read on the school’s pages');
});

test('a sign-in that finishes while an earlier page is still being checked is not missed', async (t) => {
  at(SCHOOL, t);
  const w = school();
  const connected = w.manager.connect('avenue');
  await settle();
  const slow = Promise.withResolvers();
  w.state.gate = slow.promise;
  w.load(`https://${SCHOOL}/d2l/lp/auth/login`);
  w.state.in = true;
  w.load(`https://${SCHOOL}/d2l/home`);
  await settle();
  slow.resolve();
  assert.equal(await connected, true);
});

test('cancelling closes the school’s window and leaves the site disconnected', async (t) => {
  at(SCHOOL, t);
  const w = school();
  const connected = w.manager.connect('avenue');
  await settle();
  w.manager.closeSignInWindow('avenue');
  assert.equal(await connected, false);
  assert.equal(w.windows[0].destroyed, true);
});

test('a lapsed session renews through a live single sign-on without showing a window', async (t) => {
  at(SCHOOL, t);
  let naps = 0;
  const w = school({ onSleep: (state) => { naps += 1; if (naps === 2) state.in = true; } });
  assert.equal(await w.manager.ensure('avenue', { automatic: true }), true);
  assert.equal(w.windows.length, 1);
  assert.equal(w.windows[0].shown, false);
  assert.equal(w.windows[0].destroyed, true);
});

test('when the school wants a sign-in, it is tried once and then waits for the person', async (t) => {
  at(SCHOOL, t);
  const w = school();
  assert.equal(await w.manager.ensure('avenue', { automatic: true }), false);
  const status = w.manager.status('avenue');
  assert.equal(status.state, 'blocked');
  assert.equal(status.detail, 'Your school asks you to sign in again.');
  assert.equal(status.passwordPaused, undefined, 'there is no password to update');
  await w.manager.keepAlive();
  await w.manager.keepAlive();
  assert.equal(w.windows.length, 1, 'no repeated tries that could buzz a phone');
  const connected = w.manager.connect('avenue');
  await settle();
  w.state.in = true;
  w.load(`https://${SCHOOL}/d2l/home`);
  assert.equal(await connected, true);
  assert.equal(w.manager.status('avenue').state, 'signed-in');
});

test('being offline is not a sign-in problem', async (t) => {
  at(SCHOOL, t);
  const w = school();
  w.state.offline = true;
  assert.equal(await w.manager.ensure('avenue', { automatic: true }), false);
  assert.equal(w.manager.status('avenue').state, 'unknown');
  assert.equal(w.windows.length, 0);
});

test('a sync asks only the chosen school, and its links point there', async (t) => {
  at(SCHOOL, t);
  const hosts = new Set();
  const body = (pathname) => {
    if (pathname.includes('/myenrollments/')) return { Items: [{ OrgUnit: { Id: 7, Name: 'CS 101 Fall' }, Access: { IsActive: true } }] };
    if (pathname.endsWith('/dropbox/folders/')) return [{ Id: 3, Name: 'Essay', DueDate: '2026-12-30T04:59:00.000Z' }];
    if (pathname.endsWith('/news/')) return [{ Id: 9, Title: 'Welcome', Body: { Html: '<p>Hi</p>' }, StartDate: '2026-12-01T00:00:00.000Z', IsPublished: true, Attachments: [] }];
    return [];
  };
  const result = await runAvenueSync({
    config: { courses: [], avenueCourses: ['7'] }, downloads: false,
    fetchFn: async (url) => { const { hostname, pathname } = new URL(url); hosts.add(hostname); return new Response(JSON.stringify(body(pathname))); },
  });
  assert.deepEqual([...hosts], [SCHOOL]);
  assert.equal(result.deadlines[0].url, `https://${SCHOOL}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=7&db=3`);
  assert.equal(result.texts[0].url, `https://${SCHOOL}/d2l/le/news/7/9/view`);
});
