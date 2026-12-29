'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SettingsStore, LINK_TOKEN_FILE, validateLinkToken } = require('../src/storage.cjs');
const { validateSettings } = require('../src/config.cjs');
const { createGithubRemote } = require('../src/replica/remote-github.cjs');
const { createReplicator, POLL_MS, FAST_POLL_MS, PUSH_DEBOUNCE_MS, REQUEST_TTL_MS } = require('../src/replica/replicator.cjs');
const { createLinkControl, buildLinkState, nextBanner, createRequestHandler, handledFile } = require('../src/replica/link-control.cjs');
const { openBoard } = require('../src/board/store.cjs');

const TOKEN = 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz';
const CLASSIC = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ots-link-'));
const fakeSafeStorage = (extra = {}) => ({
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(`enc:${Buffer.from(value).toString('base64')}`),
  decryptString: (buffer) => Buffer.from(buffer.toString().replace(/^enc:/, ''), 'base64').toString(),
  ...extra,
});
const settings = (link = {}) => validateSettings({ link: { enabled: true, repo: 'Someone/sync-data', name: 'Desk', ...link } });

// ---- Token storage ----

test('a token saves encrypted in its own owner-only file, loads back trimmed, and clears', async () => {
  const directory = tempDir();
  const store = new SettingsStore(directory, fakeSafeStorage());
  assert.equal(await store.hasLinkToken(), false);
  assert.equal(await store.loadLinkToken(), '');
  await store.saveLinkToken(`  ${TOKEN}\n`);
  assert.equal(LINK_TOKEN_FILE, 'credentials-github.bin');
  const file = path.join(directory, LINK_TOKEN_FILE);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(TOKEN));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(await store.hasLinkToken(), true);
  assert.equal(await store.loadLinkToken(), TOKEN);
  await store.save(settings());
  assert.ok(!fs.readFileSync(path.join(directory, 'settings.json'), 'utf8').includes('github_pat_'));
  await store.saveLinkToken(CLASSIC);
  assert.equal(await store.loadLinkToken(), CLASSIC);
  await store.forgetLinkToken();
  assert.equal(await store.hasLinkToken(), false);
  assert.equal(await store.loadLinkToken(), '');
});

test('the async safeStorage path re-encrypts a token when asked to', async () => {
  const directory = tempDir();
  let encrypts = 0;
  const base = fakeSafeStorage();
  const store = new SettingsStore(directory, {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (value) => { encrypts += 1; return base.encryptString(value); },
    decryptStringAsync: async (buffer) => ({ result: base.decryptString(buffer), shouldReEncrypt: encrypts === 1 }),
  });
  await store.saveLinkToken(TOKEN);
  assert.equal(await store.loadLinkToken(), TOKEN);
  assert.equal(encrypts, 2);
});

test('bad token formats are refused without repeating the input', async () => {
  const store = new SettingsStore(tempDir(), fakeSafeStorage());
  const bad = ['', '   ', 'hunter2-secret', 'gho_abcdef123456', `ghp_${'a'.repeat(260)}`, 'ghp_abc\ninjected', 'github_pat_abc def', 'ghp_', null, 42];
  for (const input of bad) {
    await assert.rejects(store.saveLinkToken(input), (error) => {
      assert.match(error.message, /GitHub token/);
      // 'ghp_' alone is part of the hint itself, so only longer inputs are checked for echoes.
      if (typeof input === 'string' && input.trim().length > 6) assert.ok(!error.message.includes(input.trim()));
      return true;
    });
  }
  assert.equal(await store.hasLinkToken(), false);
  assert.equal(validateLinkToken(` ${CLASSIC} `), CLASSIC);
});

test('an unavailable Keychain refuses the token rather than storing it in plain text', async () => {
  const directory = tempDir();
  const store = new SettingsStore(directory, fakeSafeStorage({ isEncryptionAvailable: () => false }));
  await assert.rejects(store.saveLinkToken(TOKEN), /Keychain is unavailable/);
  assert.equal(fs.existsSync(path.join(directory, LINK_TOKEN_FILE)), false);
  assert.deepEqual(fs.readdirSync(directory).filter((name) => fs.readFileSync(path.join(directory, name), 'utf8').includes(TOKEN)), []);
});

// ---- Link control: token never leaks ----

function control({ store, fetchFn = async () => new Response('{}', { status: 200 }) } = {}) {
  const logs = [];
  const restarts = [];
  const link = createLinkControl({
    store: store ?? new SettingsStore(tempDir(), fakeSafeStorage()),
    log: (message, kind) => logs.push(`${kind}:${message}`),
    onTokenChange: async () => { restarts.push(Date.now()); },
    createRemote: (options) => createGithubRemote({ fetch: fetchFn, ...options }),
  });
  return { link, logs, restarts };
}

test('saving a token restarts the link and tells the window only that one is saved', async () => {
  const { link, logs, restarts } = control();
  const answer = await link.saveToken({ token: TOKEN });
  assert.deepEqual(answer, { hasToken: true });
  assert.equal(restarts.length, 1);
  assert.equal(await link.getToken(), TOKEN);
  assert.equal(await link.hasToken(), true);
  assert.deepEqual(await link.clearToken(), { hasToken: false });
  assert.equal(restarts.length, 2);
  assert.equal(await link.getToken(), null);
  assert.ok(logs.every((line) => !line.includes(TOKEN)));
});

test('the token never appears in logs, errors or the window payload', async () => {
  const leaky = {
    saveLinkToken: async (value) => { throw new Error(`could not store ${value}`); },
    loadLinkToken: async () => { throw new Error('locked'); },
    hasLinkToken: async () => false,
    forgetLinkToken: async () => {},
  };
  const { link, logs } = control({ store: leaky });
  await assert.rejects(link.saveToken({ token: TOKEN }), (error) => !error.message.includes(TOKEN) && /\[token\]/.test(error.message));
  // A short bad input is refused with the fixed copy, not scrubbed into it.
  await assert.rejects(link.saveToken({ token: 'a' }), { message: 'That is not a GitHub token. It should start with github_pat_ or ghp_.' });
  assert.equal(await link.getToken(), null);
  assert.equal(await link.getToken(), null);
  assert.equal(logs.filter((line) => line.startsWith('error:')).length, 1, 'a read failure is logged once');
  const { link: good, logs: goodLogs } = control({ fetchFn: async () => { throw new Error(`socket said ${TOKEN}`); } });
  await good.saveToken({ token: TOKEN });
  const checked = await good.check({ repo: 'Someone/sync-data' }, settings());
  assert.equal(checked.outcome, 'offline');
  const state = buildLinkState({
    settings: settings(), hasToken: true, status: { state: 'ok', lastPushAt: null, lastPullAt: null, lastError: '' },
    peers: [{ deviceId: B, name: 'Mac', platform: 'darwin', writtenAt: '2026-11-17T00:00:00.000Z', token: TOKEN, requests: [{ id: TOKEN }], health: { avenue: { auth: 'signed-in', lastError: '', secret: TOKEN } }, banner: null }],
  });
  for (const text of [JSON.stringify(checked), JSON.stringify(state), goodLogs.join('\n'), logs.join('\n')]) assert.ok(!text.includes(TOKEN));
  assert.deepEqual(Object.keys(state.peers[0]).sort(), ['banner', 'clockWarning', 'deviceId', 'lastSeenAt', 'name', 'platform', 'sites']);
  assert.deepEqual(state.peers[0].sites, { avenue: { auth: 'signed-in', lastError: '' } });
});

test('the window payload says off, needs a token, or the replicator state', () => {
  assert.equal(buildLinkState({ settings: settings({ enabled: false }), hasToken: true }).state, 'off');
  assert.equal(buildLinkState({ settings: settings(), hasToken: false }).state, 'no-token');
  assert.equal(buildLinkState({ settings: settings(), hasToken: true }).state, 'starting');
  assert.equal(buildLinkState({ settings: settings(), hasToken: true, status: { state: 'auth', lastError: 'GitHub did not accept the access token.' } }).state, 'auth');
});

// ---- Setup code ----

test('a setup code carries the repo and token to another computer, which saves them only after GitHub agrees', async () => {
  const first = control();
  await assert.rejects(first.link.setupCode(settings()), /Save a sync repo/);
  await first.link.saveToken({ token: TOKEN });
  const code = await first.link.setupCode(settings());
  const fresh = validateSettings({});

  const calls = [];
  const second = control({ fetchFn: async (url) => { calls.push(url); return new Response('{"private":true}', { status: 200 }); } });
  assert.equal(await second.link.join({ code: `  ${code}\n` }, fresh), 'Someone/sync-data');
  assert.equal(await second.link.getToken(), TOKEN);
  assert.deepEqual(calls, ['https://api.github.com/repos/Someone/sync-data']);

  for (const [answer, message] of [[() => new Response('{"private":false}'), /public/], [() => new Response('{}', { status: 401 }), /did not accept/], [() => { throw new TypeError('x'); }, /Could not reach/]]) {
    const refused = control({ fetchFn: async () => answer() });
    await assert.rejects(refused.link.join({ code }, fresh), message);
    assert.equal(await refused.link.hasToken(), false);
  }
  assert.ok([...first.logs, ...second.logs].every((line) => !line.includes(TOKEN) && !line.includes(code)));
});

test('a bad setup code is refused before any request, without repeating it', async () => {
  const encode = (value) => `ots1-${Buffer.from(JSON.stringify(value)).toString('base64url')}`;
  const { link } = control({ fetchFn: async () => { assert.fail('no request expected'); } });
  for (const code of [undefined, '', TOKEN, 'ots1-', 'ots1-%%%', encode(null), encode(['', TOKEN]), encode(['../evil', TOKEN]), encode(['a/b', 'hunter2'])]) {
    await assert.rejects(link.join({ code }, validateSettings({})), { message: 'That is not a setup code. Copy it again from Settings, Devices on your other computer.' });
  }
  assert.equal(await link.hasToken(), false);
});

// ---- Check link ----

test('check link makes one authenticated GET of the repo and maps each answer', async () => {
  const cases = [
    [() => new Response('{}', { status: 200 }), 'ok'],
    [() => new Response('{}', { status: 401 }), 'bad-token'],
    [() => new Response('{}', { status: 403 }), 'no-access'],
    [() => new Response('{}', { status: 404 }), 'no-access'],
    [() => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), 'error'],
    [() => new Response('{}', { status: 500 }), 'error'],
    [() => { throw new TypeError('fetch failed'); }, 'offline'],
  ];
  for (const [answer, outcome] of cases) {
    const calls = [];
    const { link } = control({ fetchFn: async (url, init) => { calls.push({ url, init }); return answer(); } });
    await link.saveToken({ token: TOKEN });
    const result = await link.check({ repo: 'Other/repo-two' }, settings());
    assert.equal(result.outcome, outcome);
    assert.ok(result.message && !result.message.includes(TOKEN));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.github.com/repos/Other/repo-two');
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.ok(!calls[0].url.includes(TOKEN));
  }
});

test('check link with no token answers without the network, and refuses a bad repo', async () => {
  let called = 0;
  const { link } = control({ fetchFn: async () => { called += 1; return new Response('{}'); } });
  assert.deepEqual(await link.check({}, settings()), { outcome: 'no-token', message: 'Save a GitHub token first.' });
  await link.saveToken({ token: TOKEN });
  await assert.rejects(link.check({ repo: 'not a repo' }, settings()), /owner\/name/);
  assert.equal(called, 0);
});

// ---- Banner, fast poll, requests ----

let tick = 0;
let offsetMs = 0;
const clock = () => new Date(Date.UTC(2026, 10, 1, 0, 0, (tick += 1)) + offsetMs);

function memoryRemote() {
  const files = new Map();
  let counter = 0;
  const calls = { write: 0 };
  return {
    files, calls,
    async listDevices() { return { files: [...files].map(([id, f]) => ({ id, sha: f.sha })), unchanged: false }; },
    async readDevice(id) { const f = files.get(id); return f ? { text: f.text, sha: f.sha } : null; },
    async writeDevice(id, text) { calls.write += 1; counter += 1; files.set(id, { text, sha: `s${counter}` }); return { sha: `s${counter}` }; },
  };
}

function fakeTimers() {
  const pending = [];
  return {
    setTimer: (fn, ms) => { const handle = { fn, ms, live: true }; pending.push(handle); return handle; },
    clearTimer: (handle) => { if (handle) handle.live = false; },
    next: () => pending.filter((h) => h.live).at(-1)?.ms,
    async fire(ms) {
      const handle = pending.find((h) => h.live && h.ms === ms);
      assert.ok(handle, `no live timer for ${ms} ms`);
      handle.live = false;
      handle.fn();
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

function device(remote, id, name, extra = {}) {
  const dir = extra.dir ?? tempDir();
  const board = openBoard(path.join(dir, `board-${id}.db`), { deviceId: id, now: clock });
  const timers = fakeTimers();
  const requests = [];
  const handled = handledFile(path.join(dir, 'link-requests.json'));
  const replicator = createReplicator({
    board, remote, deviceId: id, getInfo: () => ({ name, platform: 'test' }), getLocal: extra.getLocal,
    onRequest: (r) => requests.push(r), now: clock, setTimer: timers.setTimer, clearTimer: timers.clearTimer,
    randomId: extra.randomId, loadHandled: handled.load, saveHandled: handled.save,
  });
  return { board, timers, replicator, requests, dir };
}

test('the local banner keeps its time while the same prompt waits, and clears when it ends', () => {
  const first = nextBanner(null, [{ site: 'avenue', state: 'waiting-mfa', mfaNumber: '42' }], new Date('2026-11-17T10:00:00Z'));
  assert.deepEqual(first, { site: 'avenue', mfaNumber: '42', at: '2026-11-17T10:00:00.000Z' });
  assert.equal(nextBanner(first, [{ site: 'avenue', state: 'waiting-mfa', mfaNumber: '42' }], new Date('2026-11-17T10:01:00Z')), first);
  assert.equal(nextBanner(first, [{ site: 'avenue', state: 'waiting-mfa', mfaNumber: '17' }], new Date('2026-11-17T10:02:00Z')).at, '2026-11-17T10:02:00.000Z');
  assert.equal(nextBanner(first, [{ site: 'avenue', state: 'signed-in', mfaNumber: '' }]), null);
  assert.equal(nextBanner(null, [{ site: 'echo', state: 'waiting-mfa' }]).mfaNumber, '');
});

test('a local banner goes into the replica, turns on fast poll and is pushed once', async () => {
  const remote = memoryRemote();
  let banner = null;
  const a = device(remote, A, 'Desk', { getLocal: () => ({ banner }) });
  await a.replicator.start();
  assert.equal(a.timers.next(), POLL_MS);
  banner = { site: 'avenue', mfaNumber: '42', at: clock().toISOString() };
  a.replicator.notifyChange();
  assert.equal(a.timers.next(), PUSH_DEBOUNCE_MS);
  await a.timers.fire(PUSH_DEBOUNCE_MS);
  assert.deepEqual(JSON.parse(remote.files.get(A).text).banner, banner);
  assert.equal(a.timers.next(), FAST_POLL_MS);
  const writes = remote.calls.write;
  await a.timers.fire(FAST_POLL_MS);
  await a.timers.fire(FAST_POLL_MS);
  assert.equal(remote.calls.write, writes, 'an unchanged banner makes no push');
  banner = null;
  a.replicator.notifyChange();
  assert.equal(a.timers.next(), PUSH_DEBOUNCE_MS);
  await a.timers.fire(PUSH_DEBOUNCE_MS);
  assert.equal(JSON.parse(remote.files.get(A).text).banner, null);
  assert.equal(a.timers.next(), POLL_MS);
});

test('a peer banner turns on fast poll until it clears or goes stale', async () => {
  const remote = memoryRemote();
  let banner = null;
  const a = device(remote, A, 'Desk', { getLocal: () => ({ banner }) });
  const b = device(remote, B, 'Mac');
  await a.replicator.start();
  await b.replicator.start();
  assert.equal(b.timers.next(), POLL_MS);
  banner = { site: 'avenue', mfaNumber: '42', at: clock().toISOString() };
  a.replicator.notifyChange();
  await a.timers.fire(PUSH_DEBOUNCE_MS);
  await b.timers.fire(POLL_MS);
  assert.equal(b.replicator.peers()[0].banner.mfaNumber, '42');
  assert.equal(b.timers.next(), FAST_POLL_MS);
  const shown = buildLinkState({ settings: settings(), hasToken: true, peers: b.replicator.peers(), nowMs: clock().getTime() });
  assert.deepEqual(shown.peers[0].banner, banner);
  offsetMs += REQUEST_TTL_MS + 60000;
  await b.timers.fire(FAST_POLL_MS);
  assert.equal(b.timers.next(), POLL_MS, 'a stale peer banner no longer holds fast poll');
  assert.equal(buildLinkState({ settings: settings(), hasToken: true, peers: b.replicator.peers(), nowMs: clock().getTime() }).peers[0].banner, null);
});

test('a sign-in request is handled once by its target only, and survives a restart', async () => {
  const remote = memoryRemote();
  const ids = ['req-sign-in', 'req-broadcast-sign-in'];
  const a = device(remote, A, 'Desk', { randomId: () => ids.shift() });
  const dirB = tempDir();
  const b = device(remote, B, 'Mac', { dir: dirB });
  const c = device(remote, C, 'Laptop');
  await a.replicator.start();
  // B and C have seen A's file once already: a computer seen for the first time is not trusted with requests.
  await b.replicator.start();
  await c.replicator.start();
  assert.throws(() => a.replicator.request('sign-in', 'avenue'), /needs a computer/);
  assert.throws(() => a.replicator.request('format-disk', 'avenue', B), /Unknown request/);
  assert.throws(() => a.replicator.request('sign-in', 'avenue', 'not-a-uuid'), /Unknown computer/);
  a.replicator.request('sign-in', 'avenue', B);
  assert.equal(a.timers.next(), PUSH_DEBOUNCE_MS);
  await a.timers.fire(PUSH_DEBOUNCE_MS);
  assert.equal(a.timers.next(), FAST_POLL_MS, 'an outgoing sign-in polls fast for the banner');
  await b.replicator.syncNow();
  await c.replicator.syncNow();
  assert.deepEqual(b.requests.map((r) => [r.type, r.site, r.from.name]), [['sign-in', 'avenue', 'Desk']]);
  assert.equal(c.requests.length, 0);
  await b.replicator.syncNow();
  assert.equal(b.requests.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dirB, 'link-requests.json'), 'utf8')).map((e) => e.id), ['req-sign-in']);
  await b.replicator.stop();
  const again = device(remote, B, 'Mac', { dir: dirB });
  await again.replicator.start();
  assert.equal(again.requests.length, 0, 'a restart does not take the request again');
});

test('a request older than five minutes is not handled', async () => {
  const remote = memoryRemote();
  const a = device(remote, A, 'Desk', { randomId: () => 'req-old' });
  await a.replicator.start();
  a.replicator.requestSync('echo');
  await a.timers.fire(PUSH_DEBOUNCE_MS);
  offsetMs += REQUEST_TTL_MS + 1000;
  const b = device(remote, B, 'Mac');
  await b.replicator.start();
  assert.equal(b.requests.length, 0);
});

test('the request handler signs in then syncs, runs sync-now, and skips a site that is off', async () => {
  const calls = [];
  const logs = [];
  const enabled = { avenue: true, echo: false };
  const handle = createRequestHandler({
    sites: { avenue: { title: 'Brightspace' }, echo: { title: 'Echo360' } }, isEnabled: (site) => enabled[site],
    signInForPeer: async (site) => { calls.push(`sign-in:${site}`); return true; },
    runNow: async (site) => { calls.push(`run:${site}`); },
    log: (message) => logs.push(message),
  });
  handle({ type: 'sign-in', site: 'avenue', from: { name: 'Desk' } });
  handle({ type: 'sync-now', site: 'avenue', from: { name: 'Desk' } });
  handle({ type: 'sign-in', site: 'echo', from: { name: 'Desk' } });
  handle({ type: 'sign-in', site: 'nowhere', from: { name: 'Desk' } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.sort(), ['run:avenue', 'run:avenue', 'sign-in:avenue']);
  assert.ok(logs.some((line) => /Echo360, which is off here/.test(line)));
  const failing = createRequestHandler({
    sites: { avenue: { title: 'Brightspace' } }, isEnabled: () => true,
    signInForPeer: () => { throw new Error('Brightspace is off.'); }, runNow: async () => {}, log: (message) => logs.push(message),
  });
  failing({ type: 'sign-in', site: 'avenue', from: { name: 'Desk' } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(logs.some((line) => /signing in to Brightspace for Desk failed/.test(line)));
});

test('a peer sync-now for one site waits out the same 30 s cooldown as POST /sync', async () => {
  const { SYNC_COOLDOWN_MS } = require('../src/board/api.cjs');
  let clock = 1_000_000;
  const runs = [];
  const logs = [];
  const handle = createRequestHandler({
    sites: { avenue: { title: 'Brightspace' }, echo: { title: 'Echo360' } }, isEnabled: () => true,
    signInForPeer: async () => true, runNow: async (site) => { runs.push(site); },
    log: (message) => logs.push(message), now: () => clock,
  });
  const sync = (site) => handle({ type: 'sync-now', site, from: { name: 'Desk' } });
  sync('avenue');
  sync('avenue');
  sync('echo');
  clock += SYNC_COOLDOWN_MS - 1000;
  sync('avenue');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(runs.sort(), ['avenue', 'echo'], 'one run per site inside the cooldown');
  assert.equal(logs.filter((line) => /moments after the last time; skipped/.test(line)).length, 2);
  clock += 2000;
  sync('avenue');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs.filter((site) => site === 'avenue').length, 2, 'after 30 s it runs again');
  handle({ type: 'sign-in', site: 'avenue', from: { name: 'Desk' } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runs.filter((site) => site === 'avenue').length, 3, 'a sign-in request still syncs after signing in');
});
