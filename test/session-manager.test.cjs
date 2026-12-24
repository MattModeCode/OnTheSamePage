'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createSessionManager, SessionExpired, retryOnExpiry, signInProblem, nextDaytime, KEEP_ALIVE_MS, FIRST_RETRY_MS, LATER_RETRY_MS, SETTLE_MS } = require('../src/session/session-manager.cjs');
const { probeUrl } = require('../src/session/probe.cjs');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'session', name), 'utf8');
const MS = 'https://login.microsoftonline.com/tenant/saml2';
const LC = 'https://loncapa.physics.mcmaster.ca/adm/roles';
const MCMASTER = ['avenue', 'echo', 'childsmath'];
const NOON = new Date(2026, 10, 16, 12, 0).getTime();

function reply({ status = 200, url, type = 'text/html', body = '' }) {
  const response = {
    ok: status >= 200 && status < 300, status, url,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? type : null) },
    text: async () => body,
    clone: () => response,
  };
  return response;
}

// What each site's probe URL answers with, signed in or out.
const ANSWERS = {
  avenue: { in: { type: 'application/json', body: '{"Identifier":"1","UniqueName":"student"}' }, out: { status: 403, type: 'application/json', body: '{}' } },
  echo: { in: { type: 'application/json', body: '{"data":[]}' }, out: { url: 'https://login.echo360.ca/login', body: fixture('echo-login.html') } },
  childsmath: { in: { body: fixture('childsmath-signed-in.html') }, out: { url: 'https://www.childsmath.ca/?disconnect=1', body: '<html></html>' } },
  loncapa: { in: { body: fixture('loncapa-signed-in.html') }, out: { body: fixture('loncapa-signed-out.html') } },
};

// A fake world: a server per site, a clock, timers, and scripted sign-in windows.
function world({ server = {}, start = NOON, script = () => [], enabled = () => true, busy = () => false, syncOnly = () => false, routes = {}, rejected, backoff, pending, onSleep = () => {}, fill = () => true } = {}) {
  const state = { avenue: 'in', echo: 'in', childsmath: 'in', loncapa: 'in', ...server };
  let clock = start;
  let timers = [];
  let nextTimer = 1;
  const windows = [];
  const probes = [];
  const notes = [];
  const logs = [];
  const changes = [];
  const saved = [];
  const savedBackoff = [];
  const savedPending = [];
  let gate = null;

  const fetchFn = async (partition, url, init) => {
    if (gate) await gate.promise;
    if (routes[url]) return routes[url](init);
    const site = Object.keys(ANSWERS).find((id) => probeUrl(id) === url);
    if (!site) throw new Error(`unexpected request ${url}`);
    probes.push(site);
    if (state[site] === 'offline') throw new Error('ENOTFOUND');
    const answer = ANSWERS[site][state[site]];
    return reply({ url, ...answer });
  };

  const createHiddenWindow = ({ site, partition, url }) => {
    const pages = script(site, windows.filter((entry) => entry.site === site).length);
    const entry = { site, partition, url, pages, index: 0, calls: [], destroyed: false, shown: false, closed: [] };
    entry.handle = {
      ready: Promise.resolve(),
      execute: async (fn, argument, options) => {
        if (fn.name !== 'inspectAuthPage') { const call = { fn: fn.name, argument, options }; entry.calls.push(call); return fill(call); }
        const page = pages[Math.min(entry.index++, pages.length - 1)] || { url: 'about:blank' };
        // Reaching the site after sign-in is when the server starts answering signed in.
        if (page.signsIn) for (const id of page.signsIn) state[id] = 'in';
        return page;
      },
      navigate: async (target) => { entry.calls.push({ fn: 'navigate', argument: target }); },
      show: () => { entry.shown = true; },
      destroy: () => { entry.destroyed = true; for (const listener of entry.closed) listener(); },
      isDestroyed: () => entry.destroyed,
      onClosed: (listener) => entry.closed.push(listener),
    };
    windows.push(entry);
    return entry.handle;
  };

  const manager = createSessionManager({
    createHiddenWindow, fetchFn,
    getCredentials: async (site) => (site === 'loncapa' ? { email: 'student1', password: 'lc-pw', domain: 'macphys' } : { email: 'student@mcmaster.ca', password: 'pw' }),
    notify: (title, body) => notes.push(body),
    log: (message, kind) => logs.push({ message, kind }),
    now: () => clock,
    sleep: async (ms) => { clock += ms; onSleep(ms, state); },
    setTimer: (fn, ms) => { const id = nextTimer++; timers = [...timers, { id, fn, at: clock + ms }]; return id; },
    clearTimer: (id) => { timers = timers.filter((timer) => timer.id !== id); },
    isEnabled: enabled,
    isBusy: busy,
    isSyncOnly: syncOnly,
    rejected,
    saveRejected: (blocked) => { saved.push(blocked); },
    backoff,
    saveBackoff: (entries) => { savedBackoff.push(entries); },
    pending,
    savePending: (markers) => { savedPending.push(markers); },
  });
  manager.onChange((site, status) => changes.push({ site, ...status }));

  return {
    manager, state, windows, probes, notes, logs, changes, saved, savedBackoff, savedPending,
    // Holds every request until the returned function is called.
    hold() { let release; gate = { promise: new Promise((resolve) => { release = resolve; }) }; return () => { gate = null; release(); }; },
    get clock() { return clock; },
    set clock(value) { clock = value; },
    timers: () => timers,
    // Runs every timer due by now, as the real clock would.
    async fire() {
      const due = timers.filter((timer) => timer.at <= clock);
      timers = timers.filter((timer) => timer.at > clock);
      await Promise.all(due.map((timer) => timer.fn()));
    },
  };
}

const AVENUE_SIGN_IN = [
  { url: 'https://avenue.cllmcmaster.ca/d2l/login' },
  { url: MS, msEmail: true },
  { url: MS, msPassword: true },
  { url: MS, kmsi: true },
  { url: 'https://avenue.cllmcmaster.ca/d2l/home', signsIn: MCMASTER },
];

test('a live session short-circuits: no window, status signed in', async () => {
  const w = world();
  assert.equal(await w.manager.ensure('avenue'), true);
  assert.equal(w.windows.length, 0);
  const status = w.manager.status('avenue');
  assert.equal(status.state, 'signed-in');
  assert.equal(status.checkedAt, NOON);
});

test('a signed-out site is signed in by SignIn in a hidden window, then probed again', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => AVENUE_SIGN_IN });
  assert.equal(await w.manager.ensure('avenue'), true);
  assert.equal(w.windows.length, 1);
  const [window] = w.windows;
  assert.equal(window.partition, 'persist:mcmaster');
  assert.match(window.url, /avenue\.mcmaster\.ca\/login\.php/, 'starts from the sign-in entry');
  assert.equal(window.calls.filter((call) => call.argument?.value === 'pw').length, 1, 'the password is filled once');
  assert.equal(window.destroyed, true, 'the hidden window is closed after the run');
  assert.equal(w.manager.status('avenue').state, 'signed-in');
  assert.ok(w.probes.filter((site) => site === 'avenue').length >= 2, 'probed before and after');
  assert.ok(w.changes.some((change) => change.site === 'avenue' && change.state === 'signing-in'));
});

test('concurrent ensure calls for one site share one run', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => AVENUE_SIGN_IN });
  const first = w.manager.ensure('avenue');
  const second = w.manager.ensure('avenue');
  assert.equal(first, second);
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(w.windows.length, 1);
});

test('a McMaster sign-in re-probes the other McMaster sites, and siblings never start a second sign-in', async () => {
  const w = world({ server: { avenue: 'out', echo: 'out', childsmath: 'out' }, script: () => AVENUE_SIGN_IN });
  assert.equal(await w.manager.ensure('avenue'), true);
  assert.equal(w.manager.status('echo').state, 'signed-in');
  assert.equal(w.manager.status('childsmath').state, 'signed-in');
  assert.equal(w.windows.length, 1);

  const again = world({ server: { avenue: 'out', echo: 'out', childsmath: 'out' }, script: () => AVENUE_SIGN_IN });
  await again.manager.keepAlive();
  assert.equal(again.windows.length, 1, 'one sign-in covers all three');
  for (const site of MCMASTER) assert.equal(again.manager.status(site).state, 'signed-in', site);
});

test('an unreachable site does not drive sign-in', async () => {
  const w = world({ server: { avenue: 'offline' }, script: () => AVENUE_SIGN_IN });
  assert.equal(await w.manager.ensure('avenue'), false);
  assert.equal(w.windows.length, 0);
  assert.equal(w.manager.status('avenue').state, 'unknown');
  assert.match(signInProblem('avenue', w.manager.status('avenue')).message, /Could not reach Brightspace/);
});

test('an unanswered approval shows the number, notifies once, then retries on a daytime schedule', async () => {
  const waiting = [{ url: MS, mfaNumber: '42' }];
  const w = world({ server: { avenue: 'out' }, script: () => waiting });
  assert.equal(await w.manager.ensure('avenue'), false);
  const asked = w.changes.find((change) => change.state === 'waiting-mfa');
  assert.equal(asked.mfaNumber, '42');
  assert.deepEqual(w.notes, ['Enter 42 in Microsoft Authenticator.']);
  assert.deepEqual([w.manager.status('avenue').state, w.manager.status('avenue').detail], ['signed-out', 'Approval not answered']);
  assert.equal(w.windows[0].destroyed, true);

  // Before the retry is due, automatic checks leave it alone.
  const failedAt = w.clock;
  assert.equal(await w.manager.ensure('avenue', { automatic: true }), false);
  await w.manager.keepAlive();
  assert.equal(w.windows.length, 1);
  const [retry] = w.timers();
  assert.equal(retry.at, failedAt + FIRST_RETRY_MS);

  // The retry fires 15 minutes later, fails again, and the next one is 30 minutes after that.
  w.clock = retry.at;
  await w.fire();
  assert.equal(w.windows.length, 2);
  const [later] = w.timers();
  assert.ok(later.at - w.clock <= LATER_RETRY_MS && later.at - w.clock > FIRST_RETRY_MS, 'then every 30 minutes');
});

test('automatic retries wait for 08:00 after 23:00, while pressing Sign in runs at once', async () => {
  const late = new Date(2026, 10, 16, 22, 50).getTime();
  const w = world({ server: { avenue: 'out' }, start: late, script: () => [{ url: MS, mfaNumber: '7' }] });
  assert.equal(await w.manager.ensure('avenue'), false);
  const nextMorning = new Date(2026, 10, 17, 8, 0).getTime();
  assert.equal(w.timers()[0].at, nextMorning);

  w.clock = new Date(2026, 10, 16, 23, 30).getTime();
  assert.equal(await w.manager.ensure('avenue', { automatic: true }), false);
  assert.equal(w.windows.length, 1, 'no automatic sign-in at night');
  await w.manager.ensure('avenue');
  assert.equal(w.windows.length, 2, 'an explicit ensure runs immediately');

  assert.equal(nextDaytime(new Date(2026, 10, 17, 3, 0).getTime()), nextMorning);
  assert.equal(nextDaytime(new Date(2026, 10, 17, 9, 15).getTime()), new Date(2026, 10, 17, 9, 15).getTime());
  assert.equal(nextDaytime(new Date(2026, 10, 17, 23, 0).getTime()), new Date(2026, 10, 18, 8, 0).getTime());
});

test('a rejected password blocks the account and is never retried until unblocked', async () => {
  let attempt = 0;
  const w = world({
    server: { avenue: 'out', echo: 'out' },
    script: () => (attempt++ === 0 ? [{ url: MS, msPassword: true, error: 'Your password is incorrect.' }] : AVENUE_SIGN_IN),
  });
  assert.equal(await w.manager.ensure('avenue'), false);
  assert.equal(w.manager.status('avenue').state, 'blocked');
  assert.match(w.manager.status('avenue').detail, /incorrect/);

  assert.equal(await w.manager.ensure('avenue'), false, 'not even an explicit ensure');
  assert.equal(await w.manager.ensure('echo'), false, 'the whole McMaster account is blocked');
  await w.manager.keepAlive();
  w.clock += 2 * KEEP_ALIVE_MS;
  await w.fire();
  assert.equal(w.windows.length, 1);
  assert.equal(w.manager.status('echo').state, 'blocked');
  assert.equal(w.timers().length, 0, 'no retry is scheduled');

  await w.manager.unblock('mcmaster');
  assert.equal(w.manager.status('avenue').state, 'signed-in');
  assert.equal(w.manager.status('echo').state, 'signed-in');
  assert.equal(w.windows.length, 2);
});

test('a LON-CAPA sign-in uses its own partition and leaves the McMaster sites alone', async () => {
  const w = world({
    server: { loncapa: 'out' },
    script: () => [{ url: LC, lcLogin: true }, { url: LC, ready: true, signsIn: ['loncapa'] }],
  });
  assert.equal(await w.manager.ensure('loncapa'), true);
  assert.equal(w.windows[0].partition, 'persist:loncapa');
  assert.deepEqual(w.windows[0].calls.map((call) => call.fn), ['fillLoncapa']);
  assert.ok(!w.probes.includes('avenue'), 'no McMaster site is probed');
});

test('SignIn saying done is not trusted when the server still says signed out: the site is blocked until a press', async () => {
  const w = world({ server: { avenue: 'out' }, script: (_site, opened) => (opened === 0 ? [{ url: 'https://avenue.cllmcmaster.ca/d2l/home' }] : AVENUE_SIGN_IN) });
  assert.equal(await w.manager.ensure('avenue'), false);
  assert.deepEqual([w.manager.status('avenue').state, w.manager.status('avenue').detail], ['blocked', 'Signed in, but Brightspace still reports signed out.']);
  assert.equal(w.windows[0].destroyed, true);
  assert.equal(w.timers().length, 0, 'no retry every 30 minutes');

  w.clock += 2 * LATER_RETRY_MS;
  assert.equal(await w.manager.ensure('avenue', { automatic: true }), false);
  await w.manager.keepAlive();
  assert.equal(w.windows.length, 1, 'automatic sign-in stays off');
  assert.equal(w.manager.status('avenue').state, 'blocked', 'a later signed-out probe keeps the block');

  assert.equal(await w.manager.signInNow('avenue'), true, 'a press tries again');
  assert.equal(w.windows.length, 2, 'with a real sign-in');
  assert.equal(w.manager.status('avenue').state, 'signed-in');
});

test('SignIn saying done gets one settle and a second look before the server is disbelieved', async () => {
  // The cookie lands a moment after the page: the first probe after "done" still says signed out.
  const w = world({
    server: { avenue: 'out' },
    script: () => [{ url: 'https://avenue.cllmcmaster.ca/d2l/home' }],
    onSleep: (ms, state) => { if (ms === SETTLE_MS) state.avenue = 'in'; },
  });
  assert.equal(await w.manager.ensure('avenue'), true);
  assert.equal(w.manager.status('avenue').state, 'signed-in');
  assert.equal(w.windows.length, 1);
});

test('one sign-in run submits the password once and asks for approval at most once', async () => {
  // After "done", the page falls back to Microsoft: a second SignIn pass would fill the password again.
  const w = world({
    server: { avenue: 'out' },
    script: () => [{ url: MS, msPassword: true }, { url: 'https://avenue.cllmcmaster.ca/d2l/home' }, { url: MS, msPassword: true }, { url: MS, mfaNumber: '3' }],
  });
  assert.equal(await w.manager.ensure('avenue'), false);
  const [window] = w.windows;
  assert.equal(window.calls.filter((call) => call.argument?.value === 'pw').length, 1);
  assert.ok(w.notes.length <= 1);
  assert.equal(w.windows.length, 1);
  assert.equal(w.manager.status('avenue').state, 'blocked');
});

test('the password fill carries the host the window must be on', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => AVENUE_SIGN_IN });
  assert.equal(await w.manager.ensure('avenue'), true);
  const fill = w.windows[0].calls.find((call) => call.argument?.value === 'pw');
  assert.deepEqual(fill.options, { host: 'login.microsoftonline.com' });
  assert.equal(fill.argument.host, 'login.microsoftonline.com', 'the page script checks it too');
  const email = w.windows[0].calls.find((call) => call.argument?.value === 'student@mcmaster.ca');
  assert.deepEqual(email.options, { host: 'login.microsoftonline.com' }, 'the email goes only to its own sign-in page too');
  assert.equal(email.argument.host, 'login.microsoftonline.com');

  const lc = world({ server: { loncapa: 'out' }, script: () => [{ url: LC, lcLogin: true }, { url: LC, ready: true, signsIn: ['loncapa'] }] });
  await lc.manager.ensure('loncapa');
  assert.deepEqual(lc.windows[0].calls[0].options, { host: 'loncapa.physics.mcmaster.ca' });
});

test('saving a password with every McMaster site out and approval unanswered asks the phone once', async () => {
  const w = world({ server: { avenue: 'out', echo: 'out', childsmath: 'out' }, script: () => [{ url: MS, mfaNumber: '11' }] });
  const results = await w.manager.unblock('mcmaster');
  assert.equal(w.windows.length, 1, 'the waiters took the first run as their answer');
  assert.equal(w.notes.length, 1);
  assert.ok(results.slice(0, 3).every((result) => result === false));
  for (const site of MCMASTER) assert.deepEqual([w.manager.status(site).state, w.manager.status(site).detail], ['signed-out', 'Approval not answered'], site);
  assert.equal(w.timers().length, 1, 'one retry for the account');

  // The retry is one burst too.
  w.clock = w.timers()[0].at;
  await w.fire();
  assert.equal(w.windows.length, 2);
  assert.equal(w.notes.length, 2);
});

test('a waiter whose sibling signed in to Microsoft runs its own hop, without the password', async () => {
  const w = world({
    server: { avenue: 'out', echo: 'out', childsmath: 'out' },
    script: (site, count) => (count === 0
      ? [...AVENUE_SIGN_IN.slice(0, 4), { url: 'https://avenue.cllmcmaster.ca/d2l/home', signsIn: ['avenue', 'echo'] }]
      : [{ url: MS, msPassword: true }]),
  });
  const [avenue, echo, childsmath] = await Promise.all(MCMASTER.map((site) => w.manager.ensure(site, { automatic: true })));
  assert.deepEqual([avenue, echo, childsmath], [true, true, false]);
  assert.equal(w.windows.length, 2, 'Child\'s Math tried its own hop');
  assert.ok(w.windows[1].calls.every((call) => call.argument?.value !== 'pw'), 'the follow-on never typed the password');
  assert.equal(w.notes.length, 0);
  assert.equal(w.manager.status('childsmath').state, 'signed-out');
});

test('a follow-on hop finishes on the Microsoft session a sibling left', async () => {
  const w = world({
    server: { avenue: 'out', childsmath: 'out' },
    script: (site) => (site === 'childsmath'
      ? [{ url: MS, msEmail: true }, { url: MS, msPassword: true }, { url: 'https://www.childsmath.ca/childsa/forms/main_intro.php', signsIn: ['childsmath'] }]
      : [{ url: 'https://avenue.cllmcmaster.ca/d2l/home', signsIn: ['avenue'] }]),
  });
  const childsmath = w.manager.ensure('childsmath', { automatic: true });
  const avenue = w.manager.ensure('avenue', { automatic: true });
  assert.deepEqual(await Promise.all([avenue, childsmath]), [true, true]);
  assert.equal(w.windows.length, 2);
  assert.ok(w.windows.find((entry) => entry.site === 'avenue').calls.every((call) => call.argument?.value !== 'pw'));
});

test('a failed follow-on does not stop the next waiter from trying its own hop', async () => {
  const w = world({
    server: { avenue: 'out', echo: 'out', childsmath: 'out' },
    script: (site) => {
      if (site === 'avenue') return [...AVENUE_SIGN_IN.slice(0, 4), { url: 'https://avenue.cllmcmaster.ca/d2l/home', signsIn: ['avenue'] }];
      if (site === 'echo') return [{ url: MS, msPassword: true }];
      return [{ url: 'https://www.childsmath.ca/childsa/forms/main_intro.php', signsIn: ['childsmath'] }];
    },
  });
  const results = await Promise.all(MCMASTER.map((site) => w.manager.ensure(site, { automatic: true })));
  assert.deepEqual(results, [true, false, true]);
  assert.equal(w.windows.length, 3);
  assert.equal(w.timers().length, 0, 'a failed follow-on adds no back-off');
});

test('a press joining an automatic check that would refuse still gets a real attempt', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => [{ url: MS, mfaNumber: '8' }] });
  assert.equal(await w.manager.ensure('avenue'), false);
  assert.equal(w.timers().length, 1, 'a retry is pending, so automatic checks refuse');
  const automatic = w.manager.ensure('avenue', { automatic: true });
  const pressed = w.manager.ensure('avenue');
  assert.equal(automatic, pressed, 'one shared run');
  await pressed;
  assert.equal(w.windows.length, 2, 'the press upgraded it');
});

test('automatic sign-in waits for the day even on the first attempt; the detail says when', async () => {
  const night = new Date(2026, 10, 17, 2, 0).getTime();
  const w = world({ server: { avenue: 'out' }, start: night, script: () => AVENUE_SIGN_IN });
  assert.equal(await w.manager.ensure('avenue', { automatic: true }), false);
  await w.manager.keepAlive();
  assert.equal(w.windows.length, 0, 'no approval request at 02:00');
  assert.deepEqual([w.manager.status('avenue').state, w.manager.status('avenue').detail], ['signed-out', 'Signs in again at 8:00.']);
  assert.match(signInProblem('avenue', w.manager.status('avenue')).message, /sign in: Signs in again at 8:00\. Press/);

  assert.equal(await w.manager.ensure('avenue'), true, 'a manual sign-in runs at night');
  assert.equal(w.windows.length, 1);

  const morning = world({ server: { avenue: 'out' }, start: new Date(2026, 10, 17, 7, 59, 59, 500).getTime(), script: () => AVENUE_SIGN_IN });
  assert.equal(await morning.manager.ensure('avenue', { automatic: true }), true, 'a moment before 08:00 counts as 08:00');
});

test('a rejected password survives a restart until a new password; a press shows the window instead', async () => {
  const blocked = 'Microsoft sign-in said: Your password is incorrect.';
  const w = world({ server: { avenue: 'out', echo: 'out' }, rejected: { mcmaster: blocked }, script: () => AVENUE_SIGN_IN });
  assert.equal(await w.manager.ensure('avenue'), false);
  await w.manager.keepAlive();
  assert.equal(w.windows.length, 0);
  assert.deepEqual([w.manager.status('echo').state, w.manager.status('echo').detail], ['blocked', blocked]);

  // Pressing Sign in shows the sign-in window; the stored password is not sent again.
  assert.equal(await w.manager.signInNow('avenue'), false);
  assert.equal(w.windows.length, 1);
  assert.equal(w.windows[0].shown, true, 'the person signs in by hand');
  assert.deepEqual(w.windows[0].calls, [], 'nothing is filled');
  assert.deepEqual([w.manager.status('avenue').state, w.manager.status('avenue').detail], ['blocked', blocked]);
  assert.ok(!w.saved.some((entry) => entry.mcmaster === ''), 'the block stays');

  // Saving a new password (main.cjs app:password) calls unblock, which signs in with it.
  w.windows[0].handle.destroy();
  await w.manager.unblock('mcmaster');
  assert.deepEqual(w.saved.at(-1), { mcmaster: '', loncapa: '' }, 'and the cleared block is saved');
  assert.equal(w.manager.status('avenue').state, 'signed-in');
});

test('a rejected password is saved as it happens, and a new password clears it', async () => {
  let attempt = 0;
  const w = world({ server: { avenue: 'out' }, script: () => (attempt++ === 0 ? [{ url: MS, msPassword: true, error: 'Your password is incorrect.' }] : AVENUE_SIGN_IN) });
  assert.equal(await w.manager.ensure('avenue'), false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(w.saved.at(-1).mcmaster, /incorrect/);
  assert.equal(w.saved.at(-1).loncapa, '');
  await w.manager.unblock('mcmaster');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.saved.at(-1).mcmaster, '');
  assert.equal(w.manager.status('avenue').state, 'signed-in');
});

test('seeing the account signed in clears its back-off, and a blip does not', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => [{ url: MS, mfaNumber: '4' }] });
  assert.equal(await w.manager.ensure('avenue'), false);
  assert.equal(w.timers().length, 1);
  w.state.avenue = 'offline';
  await w.manager.keepAlive();
  assert.equal(w.timers().length, 1, 'an unreachable Brightspace beside signed-in siblings keeps the wait');
  // The person signs in some other way; the next check sees it.
  w.state.avenue = 'in';
  await w.manager.keepAlive();
  assert.equal(w.timers().length, 0, 'the pending retry is dropped');
  w.state.avenue = 'out';
  assert.equal(await w.manager.ensure('avenue', { automatic: true }), false);
  assert.equal(w.windows.length, 2, 'the next lapse is a first attempt again');
  assert.equal(w.timers()[0].at, w.clock + FIRST_RETRY_MS, 'with the first retry delay, not the later one');
});

test('a retry timer that fires a moment early still retries, and one that fires far too early waits', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => [{ url: MS, mfaNumber: '9' }] });
  await w.manager.ensure('avenue');
  const [retry] = w.timers();
  w.clock = retry.at - 1;
  await retry.fn();
  assert.equal(w.windows.length, 2, '1 ms early is on time');

  const [next] = w.timers();
  w.clock = next.at - 10 * 60 * 1000;
  await next.fn();
  assert.equal(w.windows.length, 2, 'ten minutes early does not run');
  assert.equal(w.timers().length, 1, 'but is armed again');
  assert.equal(w.timers()[0].at, next.at);
});

test('stop is final: no retry is armed by a run it interrupted, and stop/start never doubles the keep-alive', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => [{ url: MS, mfaNumber: '2' }] });
  const stopOnApproval = w.manager.onChange((site, status) => { if (site === 'avenue' && status.state === 'waiting-mfa') w.manager.stop(); });
  assert.equal(await w.manager.ensure('avenue'), false);
  stopOnApproval();
  assert.equal(w.timers().length, 0, 'nothing armed after stop');
  assert.equal(w.windows.length, 1, 'no window opened after stop');

  const k = world();
  await k.manager.start();
  k.clock += KEEP_ALIVE_MS;
  const release = k.hold();
  await k.fire(); // the keep-alive starts and waits on the server
  k.manager.stop();
  k.manager.start();
  release();
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(k.timers().length, 1, 'only the new start is armed');
  k.manager.stop();
  assert.equal(k.timers().length, 0);
});

test('Sign in and Show sign-in window refuse a site that is off', () => {
  const w = world({ enabled: (site) => site !== 'loncapa' });
  assert.throws(() => w.manager.signInNow('loncapa'), /LON-CAPA is off/);
  assert.throws(() => w.manager.showSignInWindow('loncapa'), /LON-CAPA is off/);
  assert.throws(() => w.manager.signInNow('nowhere'), /Unknown site/);
  assert.equal(w.windows.length, 0);
});

test('a window shown on request outlives its run, and closing it checks the account again', async () => {
  const w = world({ server: { avenue: 'out', echo: 'out' }, script: () => [{ url: MS, mfaNumber: '5' }] });
  // The person presses "Show sign-in window" while the approval is waiting.
  const stop = w.manager.onChange((site, status) => { if (site === 'avenue' && status.state === 'waiting-mfa') w.manager.showSignInWindow('avenue'); });
  assert.equal(await w.manager.ensure('avenue'), false);
  stop();
  assert.equal(w.windows.length, 1, 'the run reused the window it showed');
  const [window] = w.windows;
  assert.equal(window.shown, true);
  assert.equal(window.destroyed, false, 'kept open for the person');

  // The person signs in by hand, then closes the window.
  w.state.avenue = 'in';
  w.state.echo = 'in';
  window.handle.destroy();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.manager.status('avenue').state, 'signed-in');
  assert.equal(w.manager.status('echo').state, 'signed-in');
});

test('showSignInWindow opens a window on the entry page when none is open', () => {
  const w = world();
  w.manager.showSignInWindow('childsmath');
  assert.equal(w.windows.length, 1);
  assert.equal(w.windows[0].url, 'https://www.childsmath.ca/childsa/forms/main_login.php');
  assert.equal(w.windows[0].shown, true);
  assert.throws(() => w.manager.showSignInWindow('nowhere'), /Unknown site/);
});

test('fetch on a site session throws SessionExpired on a login redirect or a login page, and passes content', async () => {
  const file = 'https://avenue.cllmcmaster.ca/d2l/api/le/1.99/1/content/topics/2/file';
  const notes = 'https://avenue.cllmcmaster.ca/content/enforced/notes.html';
  const quiz = 'https://avenue.cllmcmaster.ca/content/enforced/quiz.html';
  const microsoft = 'https://avenue.cllmcmaster.ca/content/enforced/served-login.html';
  let inspected = 0;
  const routes = {
    [file]: () => reply({ url: file, type: 'application/pdf', body: '%PDF' }),
    [notes]: () => reply({ url: notes, body: '<html><h1>Week 3</h1></html>' }),
    [quiz]: () => reply({ url: quiz, body: '<html><h1>Quiz</h1><form><input type="password" name="pw"></form></html>' }),
    [microsoft]: () => reply({ url: microsoft, body: '<html><input name="loginfmt"></html>' }),
    'https://avenue.cllmcmaster.ca/d2l/api/lp/1.63/enrollments': () => reply({ url: 'https://avenue.cllmcmaster.ca/d2l/login?sessionExpired=1' }),
    'https://echo360.ca/section/x/syllabus': () => reply({ url: 'https://echo360.ca/section/x/syllabus', body: fixture('echo-login.html') }),
    'https://echo360.ca/big.mp4': () => { const response = reply({ url: 'https://echo360.ca/big.mp4', type: 'video/mp4' }); return { ...response, clone: () => { inspected += 1; return response; } }; },
  };
  const w = world({ routes });
  assert.equal((await w.manager.fetch('avenue', file)).status, 200);
  assert.equal((await w.manager.fetch('avenue', notes)).status, 200, 'an HTML course file is content');
  assert.equal((await w.manager.fetch('avenue', quiz)).status, 200, 'so is one that carries a password form');
  await assert.rejects(w.manager.fetch('avenue', microsoft), SessionExpired, 'the Microsoft sign-in page is not');
  assert.equal((await w.manager.fetch('echo', 'https://echo360.ca/big.mp4')).status, 200);
  assert.equal(inspected, 0, 'non-HTML bodies are never read');

  await assert.rejects(w.manager.fetch('avenue', 'https://avenue.cllmcmaster.ca/d2l/api/lp/1.63/enrollments'), (error) => error instanceof SessionExpired && error.expired === true);
  assert.equal(w.manager.status('avenue').state, 'signed-out');
  await assert.rejects(w.manager.fetch('echo', 'https://echo360.ca/section/x/syllabus'), (error) => error.expired === true && !/failed with 4\d\d/.test(error.message));
});

test('disabled sites report disabled and are skipped by keepAlive', async () => {
  const w = world({ server: { loncapa: 'out' }, enabled: (site) => site !== 'loncapa', script: () => [] });
  await w.manager.keepAlive();
  assert.equal(w.manager.status('loncapa').state, 'disabled');
  assert.ok(!w.probes.includes('loncapa'));
});

test('keepAlive leaves a site alone while its sync is running', async () => {
  const w = world({ server: { loncapa: 'out' }, busy: (site) => site === 'loncapa', script: () => [] });
  await w.manager.keepAlive();
  assert.ok(!w.probes.includes('loncapa'));
  assert.equal(w.windows.length, 0);
});

test('start checks every site and re-arms the 10-minute timer; stop clears it', async () => {
  const w = world();
  await w.manager.start();
  assert.equal(new Set(w.probes).size, 4);
  assert.equal(w.timers()[0].at, NOON + KEEP_ALIVE_MS);
  w.clock += KEEP_ALIVE_MS;
  await w.fire();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.timers().length, 1, 'armed again');
  w.manager.stop();
  assert.equal(w.timers().length, 0);
});

test('onChange returns an unsubscribe function', async () => {
  const w = world();
  const seen = [];
  const stop = w.manager.onChange((site) => seen.push(site));
  await w.manager.ensure('echo');
  stop();
  await w.manager.ensure('childsmath');
  assert.deepEqual(seen, ['echo']);
});

test('retryOnExpiry signs in once and reruns once; other errors pass straight through', async () => {
  let runs = 0;
  let signIns = 0;
  const flaky = async () => { runs += 1; if (runs === 1) throw new SessionExpired('Brightspace'); return 'done'; };
  assert.equal(await retryOnExpiry(flaky, async () => { signIns += 1; }), 'done');
  assert.deepEqual([runs, signIns], [2, 1]);

  const always = async () => { throw new SessionExpired('Brightspace'); };
  await assert.rejects(retryOnExpiry(always, async () => {}), SessionExpired);
  let called = false;
  await assert.rejects(retryOnExpiry(async () => { throw new Error('disk full'); }, async () => { called = true; }), /disk full/);
  assert.equal(called, false);
  const echoStyle = Object.assign(new Error('Echo360 signed you out.'), { expired: true });
  let echoRuns = 0;
  assert.equal(await retryOnExpiry(async () => { echoRuns += 1; if (echoRuns === 1) throw echoStyle; return 'ok'; }, async () => {}), 'ok');
});

test('sign-in problems say whether the site was offline or needs the person', () => {
  assert.match(signInProblem('echo', { state: 'unknown', detail: '' }).message, /Could not reach Echo360/);
  assert.match(signInProblem('avenue', { state: 'blocked', detail: 'Microsoft sign-in said: wrong' }).message, /Brightspace needs you: Microsoft/);
  assert.match(signInProblem('childsmath', { state: 'signed-out', detail: 'Approval not answered' }).message, /needs you to sign in: Approval not answered/);
});

test('a sign-in asked for by another computer never lifts a rejected password, and keeps quiet hours and the back-off', async () => {
  const blocked = 'Microsoft sign-in said: Your password is incorrect.';
  const w = world({ server: { avenue: 'out', echo: 'out' }, rejected: { mcmaster: blocked }, script: () => AVENUE_SIGN_IN });
  for (let i = 0; i < 5; i += 1) assert.equal(await w.manager.signInForPeer('avenue'), false);
  assert.equal(w.windows.length, 0, 'no sign-in is tried, so no failed login and no phone prompt');
  assert.deepEqual([w.manager.status('avenue').state, w.manager.status('avenue').detail], ['blocked', blocked]);
  assert.ok(!w.saved.some((entry) => entry.mcmaster === ''), 'the block is not cleared');

  const night = world({ server: { avenue: 'out' }, start: new Date(2026, 10, 17, 2, 0, 0).getTime(), script: () => AVENUE_SIGN_IN });
  assert.equal(await night.manager.signInForPeer('avenue'), false, 'no phone prompt at 02:00, whoever asks');
  assert.equal(night.windows.length, 0);
  assert.equal(night.manager.status('avenue').detail, 'Signs in again at 8:00.');
  night.clock = new Date(2026, 10, 17, 9, 0, 0).getTime();
  assert.equal(await night.manager.signInForPeer('avenue'), true, 'in the day it signs in');
  assert.equal(night.windows.length, 1);
  assert.throws(() => night.manager.signInForPeer('nowhere'), /Unknown site/);

  const backedOff = world({ server: { avenue: 'out' }, script: () => [{ url: MS, mfaNumber: '6' }] });
  assert.equal(await backedOff.manager.ensure('avenue'), false);
  assert.equal(backedOff.timers().length, 1, 'a retry is pending');
  for (let i = 0; i < 3; i += 1) assert.equal(await backedOff.manager.signInForPeer('avenue'), false);
  assert.equal(backedOff.windows.length, 1, 'no sign-in during the back-off');
  backedOff.clock = backedOff.timers()[0].at;
  await backedOff.manager.signInForPeer('avenue');
  assert.equal(backedOff.windows.length, 2, 'once the wait is over it may run');
});

const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const PASSWORD_THEN = (...after) => [{ url: MS, msEmail: true }, { url: MS, msPassword: true }, ...after];
const fills = (window) => window.calls.filter((call) => call.argument?.value === 'pw').length;

test('a password that went in without MFA or the site following blocks the account, and no retry is armed', async () => {
  // The page after the password is one SignIn does not recognise; the run times out.
  const w = world({ server: { avenue: 'out', echo: 'out' }, script: () => PASSWORD_THEN({ url: MS }) });
  assert.equal(await w.manager.ensure('avenue'), false);
  assert.equal(fills(w.windows[0]), 1);
  assert.equal(w.manager.status('avenue').state, 'blocked');
  assert.match(w.manager.status('avenue').detail, /did not finish after the password went in/);
  assert.equal(w.timers().length, 0, 'no retry is scheduled');
  await settle();
  assert.match(w.saved.at(-1).mcmaster, /did not finish/, 'the block is saved like a rejection');

  w.clock += 2 * LATER_RETRY_MS;
  await w.manager.keepAlive();
  assert.equal(await w.manager.ensure('echo', { automatic: true }), false);
  assert.equal(w.windows.length, 1, 'never sent again automatically');
  assert.equal(await w.manager.signInNow('avenue'), false, 'a press shows the window');
  assert.equal(fills(w.windows[1]), 0);
  assert.equal(w.windows[1].shown, true);
});

test('a fill that throws after the password may have gone in also blocks, even when the site is then unreachable', async () => {
  const w = world({
    server: { avenue: 'out' },
    script: () => PASSWORD_THEN(),
    fill: (call) => { if (call.argument?.value === 'pw') { w.state.avenue = 'offline'; throw new Error('The sign-in page did not respond.'); } return true; },
  });
  assert.equal(await w.manager.ensure('avenue'), false);
  assert.equal(w.manager.status('avenue').state, 'blocked');
  assert.equal(w.timers().length, 0);
  w.state.avenue = 'out';
  w.clock += 2 * KEEP_ALIVE_MS;
  await w.manager.keepAlive();
  assert.equal(w.windows.length, 1, 'the keep-alive does not resubmit it');
});

test('a fill refused before anything was typed is not a submission', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => PASSWORD_THEN({ url: MS }), fill: (call) => call.argument?.value !== 'pw' });
  assert.equal(await w.manager.ensure('avenue'), false);
  assert.notEqual(w.manager.status('avenue').state, 'blocked');
  assert.equal(w.timers().length, 1, 'an ordinary retry later');
});

test('MFA after the password is not a rejection: it keeps the daytime retry', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => PASSWORD_THEN({ url: MS, mfaNumber: '42' }) });
  assert.equal(await w.manager.ensure('avenue'), false);
  assert.equal(fills(w.windows[0]), 1);
  assert.deepEqual([w.manager.status('avenue').state, w.manager.status('avenue').detail], ['signed-out', 'Approval not answered']);
  assert.equal(w.timers()[0].at, w.clock + FIRST_RETRY_MS);
  w.clock = w.timers()[0].at;
  await w.fire();
  assert.equal(w.windows.length, 2, 'retried 15 minutes later');
});

test('the retry back-off survives a restart, and quitting does not erase it', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => [{ url: MS, mfaNumber: '3' }] });
  assert.equal(await w.manager.ensure('avenue'), false);
  await settle();
  const saved = w.savedBackoff.at(-1);
  assert.deepEqual(saved, { mcmaster: { failures: 1, at: w.timers()[0].at } });
  w.manager.stop();
  await settle();
  assert.deepEqual(w.savedBackoff.at(-1), saved, 'stop keeps the saved wait');

  // A new instance, three minutes later, with what was saved.
  const { at } = saved.mcmaster;
  const later = world({ server: { avenue: 'out', echo: 'out', childsmath: 'out' }, start: w.clock + 3 * 60 * 1000, backoff: saved, script: () => [{ url: MS, mfaNumber: '3' }] });
  await later.manager.start();
  assert.equal(later.windows.length, 0, 'the relaunch does not sign in during the wait');
  assert.ok(later.timers().some((timer) => timer.at === at), 'the retry timer is armed again');
  later.clock = at;
  await later.fire();
  assert.equal(later.windows.length, 1, 'it runs when the wait is over');
  await settle();
  assert.equal(later.savedBackoff.at(-1).mcmaster.failures, 2, 'and the count carries on');
  later.manager.stop();

  const broken = world({ server: { avenue: 'out' }, backoff: { mcmaster: { failures: 'x', at: 1 }, loncapa: { failures: 1, at: NOON + 365 * 24 * 60 * 60 * 1000 } }, script: () => AVENUE_SIGN_IN });
  assert.equal(await broken.manager.ensure('avenue', { automatic: true }), true, 'a malformed entry is ignored');
  await broken.manager.start();
  assert.ok(broken.timers().every((timer) => timer.at <= NOON + 24 * 60 * 60 * 1000), 'a far-future wait is clamped to a day');
  broken.manager.stop();
});

const { PAUSED } = require('../src/auth/flows.cjs');

test('the pending marker is saved before the password goes in, and cleared once MFA shows or the site signs in', async () => {
  let markerAtFill = null;
  const w = world({
    server: { avenue: 'out' },
    script: () => PASSWORD_THEN({ url: MS, mfaNumber: '21' }),
    fill: (call) => { if (call.argument?.value === 'pw') markerAtFill = w.savedPending.at(-1); return true; },
  });
  assert.equal(await w.manager.ensure('avenue'), false);
  assert.ok(Number.isFinite(markerAtFill?.mcmaster), 'saved before the fill ran');
  assert.deepEqual(w.savedPending.at(-1), {}, 'cleared at MFA');
  assert.equal(w.timers().length, 1, 'MFA keeps its retry');

  const ok = world({ server: { avenue: 'out' }, script: () => AVENUE_SIGN_IN });
  assert.equal(await ok.manager.ensure('avenue'), true);
  assert.ok(ok.savedPending.some((markers) => Number.isFinite(markers.mcmaster)));
  assert.deepEqual(ok.savedPending.at(-1), {}, 'cleared once signed in');
});

test('a marker found at launch blocks the account before anything runs, with the way out in the text', async () => {
  // The last launch was cut short (a reboot) after the password went in.
  const w = world({ server: { avenue: 'out', echo: 'out' }, pending: { mcmaster: NOON - 60 * 1000 }, script: () => AVENUE_SIGN_IN });
  await w.manager.start();
  assert.equal(w.windows.length, 0, 'the password is not sent again');
  const { state, detail } = w.manager.status('avenue');
  assert.equal(state, 'blocked');
  assert.ok(detail.endsWith(PAUSED), detail);
  await settle();
  assert.ok(w.saved.at(-1).mcmaster.endsWith(PAUSED), 'the block is saved');
  assert.deepEqual(w.savedPending.at(-1), {}, 'then the marker goes');
  assert.equal(w.manager.status('loncapa').state, 'signed-in', 'LON-CAPA had no marker');
  w.manager.stop();

  // Saving a password lifts it.
  const after = world({ server: { avenue: 'out' }, pending: { mcmaster: NOON - 60 * 1000 }, script: () => AVENUE_SIGN_IN });
  await after.manager.unblock('mcmaster');
  assert.equal(after.manager.status('avenue').state, 'signed-in');
});

test('quitting mid-run after the password went in blocks the account, with one notification', async () => {
  let typed = false;
  let stopping = null;
  const w = world({
    server: { avenue: 'out' },
    script: () => PASSWORD_THEN({ url: MS }),
    fill: (call) => { if (call.argument?.value === 'pw') typed = true; return true; },
    onSleep: () => { if (typed && !stopping) stopping = w.manager.stop(); },
  });
  assert.equal(await w.manager.ensure('avenue'), false);
  await stopping;
  assert.equal(w.manager.status('avenue').state, 'blocked');
  assert.ok(w.saved.at(-1).mcmaster.endsWith(PAUSED), 'stop waited for the block to be saved');
  assert.equal(w.notes.filter((body) => body === PAUSED).length, 1, 'stop and the loop report the block once');
  assert.equal(w.timers().length, 0, 'no retry');
});

test('a run stopped before the password went in types nothing and blocks nothing', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => PASSWORD_THEN({ url: MS }) });
  const off = w.manager.onChange((site, status) => { if (site === 'avenue' && status.state === 'signing-in') w.manager.stop(); });
  assert.equal(await w.manager.ensure('avenue'), false);
  off();
  assert.equal(w.windows.reduce((sum, window) => sum + fills(window), 0), 0);
  assert.notEqual(w.manager.status('avenue').state, 'blocked');
  assert.ok(!w.savedPending.some((markers) => 'mcmaster' in markers), 'no marker was ever set');
});

test('a saved password failure exposes paused status and a reason', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => PASSWORD_THEN({ url: MS }) });
  await w.manager.ensure('avenue');
  assert.equal(w.manager.status('avenue').passwordPaused, true);
  assert.match(w.manager.status('avenue').detail, /did not finish after the password went in.*Choose Update password/);
  assert.deepEqual(w.notes, [PAUSED]);

  const said = world({ server: { avenue: 'out' }, script: () => [{ url: MS, msPassword: true, error: 'Your password is incorrect.' }] });
  await said.manager.ensure('avenue');
  assert.equal(said.manager.status('avenue').passwordPaused, true);
  assert.match(said.manager.status('avenue').detail, /saved password may be incorrect/);
  assert.deepEqual(said.notes, ['Check your password in OnTheSamePage settings.']);
});

test('updating a blocked password saves only after a candidate is submitted and the site confirms sign-in', async () => {
  const rejected = { mcmaster: 'The saved password was refused.' };
  const w = world({
    server: { avenue: 'out' },
    rejected,
    script: (_site, attempt) => attempt === 0
      ? [{ url: MS, msPassword: true, identity: 'fixture@mcmaster.ca' }, { url: MS, msPassword: true, error: 'Fixture did not accept the password.' }]
      : AVENUE_SIGN_IN,
  });
  await w.manager.ensure('avenue');
  const saved = [];
  const account = { email: 'fixture@mcmaster.ca', password: 'candidate-password' };
  await assert.rejects(w.manager.connectWithCredentials('avenue', account, () => saved.push('rejected')), /not accepted/);
  assert.deepEqual(saved, []);
  assert.equal(w.manager.status('avenue').passwordPaused, true);
  assert.equal(w.manager.status('avenue').detail, rejected.mcmaster);
  await w.manager.connectWithCredentials('avenue', account, () => saved.push('verified'));
  assert.deepEqual(saved, ['verified']);
  assert.equal(w.manager.status('avenue').state, 'signed-in');
  assert.equal(w.saved.at(-1).mcmaster, '');
  for (const window of w.windows) assert.equal(window.calls.filter(({ argument }) => argument?.value === account.password).length, 1);
  assert.ok(!JSON.stringify([w.logs, w.changes, w.saved, w.savedPending]).includes(account.password));
});

test('an existing session cannot verify an unsubmitted candidate password', async () => {
  const w = world({ script: () => [{ url: 'https://avenue.cllmcmaster.ca/d2l/home' }] });
  await assert.rejects(w.manager.connectWithCredentials('avenue', {
    email: 'fixture@mcmaster.ca', password: 'candidate-password',
  }, () => assert.fail('unverified password was saved')), /already signed in/);
  assert.equal(w.windows[0].calls.length, 0);
});

test('a candidate password is never submitted to a different cached account', async () => {
  const w = world({
    server: { avenue: 'out' },
    script: () => [{ url: MS, msPassword: true, identity: 'different@mcmaster.ca' }],
  });
  await assert.rejects(w.manager.connectWithCredentials('avenue', {
    email: 'fixture@mcmaster.ca', password: 'candidate-password',
  }, () => assert.fail('password for another account was saved')), /different or unidentified account/);
  assert.equal(w.windows[0].calls.length, 0);
  assert.deepEqual(w.savedPending, []);
});

test('confirming an interactive session fails without opening another sign-in window', async () => {
  const w = world({ server: { avenue: 'out' } });
  assert.equal(await w.manager.connect('avenue', { showWindow: false }), false);
  assert.equal(w.windows.length, 0);
});

test('signing in by hand after a block shows the site signed in while the session lasts, and keeps the block', async () => {
  const blocked = `Microsoft sign-in said: Microsoft did not accept the password, or the page changed. ${PAUSED}`;
  const w = world({ server: { avenue: 'out' }, rejected: { mcmaster: blocked }, script: () => AVENUE_SIGN_IN });
  assert.equal(await w.manager.signInNow('avenue'), false);
  const [window] = w.windows;
  assert.equal(window.shown, true);
  w.state.avenue = 'in';
  window.handle.destroy();
  await settle();
  assert.equal(w.manager.status('avenue').state, 'signed-in', 'no blocked banner while the session is alive');
  assert.equal(await w.manager.ensure('avenue', { automatic: true }), true, 'syncs go ahead on that session');
  w.state.avenue = 'out';
  assert.equal(await w.manager.ensure('avenue', { automatic: true }), false);
  assert.equal(w.manager.status('avenue').state, 'blocked', 'when it lapses, the stored password is still not tried');
  assert.equal(w.windows.length, 1);
});


test('single-session providers are checked during sync, not during idle checks', async () => {
  const w = world({ syncOnly: (site) => ['childsmath', 'loncapa'].includes(site) });
  await w.manager.keepAlive();
  assert.ok(!w.probes.includes('childsmath'));
  assert.ok(!w.probes.includes('loncapa'));
  assert.equal(await w.manager.ensure('loncapa', { automatic: true }), true);
  assert.ok(w.probes.includes('loncapa'));
});

test('repeated probes and cancelling a provider sign-in keep the sign-in prompt visible until verified', async () => {
  const w = world({ server: { avenue: 'out' }, script: () => PASSWORD_THEN({ url: MS, mfaNumber: '42' }) });
  await w.manager.ensure('avenue');
  assert.equal(w.manager.status('avenue').actionRequired, true);
  const reconnect = w.manager.connect('avenue');
  await settle();
  w.windows.at(-1).handle.destroy();
  assert.equal(await reconnect, false);
  assert.equal(w.manager.status('avenue').actionRequired, true);
  w.state.avenue = 'offline';
  await w.manager.keepAlive();
  assert.equal(w.manager.status('avenue').actionRequired, true);
  w.state.avenue = 'in';
  await w.manager.keepAlive();
  assert.equal(w.manager.status('avenue').actionRequired, false);
});
