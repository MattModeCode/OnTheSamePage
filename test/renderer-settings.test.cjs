'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'settings.js'), 'utf8');

function renderer(api, settings) {
  const fields = new Map([['theme', { querySelector: () => ({ dataset: { theme: 'light' } }) }]]);
  const state = { settings, sites: [] };
  const rendered = [];
  const context = {
    api, state, rendered,
    loading: { during: (_region, work) => work() },
    $: (id) => {
      if (!fields.has(id)) fields.set(id, { dataset: {} });
      return fields.get(id);
    },
  };
  runInNewContext(`${source}
    renderSettings = () => rendered.push(['settings', state.settings]);
    renderConnectors = () => rendered.push(['connectors', state.settings]);
    showSaved = () => {};
  `, context);
  return { ...context, run: (script) => runInNewContext(script, context) };
}

test('interactive sign-in refreshes after an older auto-save and later edits preserve the account name', async () => {
  const old = { macId: '', loncapaUser: '', notifications: { offsets: [] } };
  let saved = { ...old };
  const olderSave = Promise.withResolvers();
  const started = Promise.withResolvers();
  let connectCalls = 0;
  const { $, state, rendered, run } = renderer({
    async save(patch) {
      assert.equal(Object.hasOwn(patch, 'macId'), false);
      assert.equal(Object.hasOwn(patch, 'loncapaUser'), false);
      saved = { ...saved, ...patch };
      started.resolve();
      return connectCalls ? saved : olderSave.promise;
    },
    async connect(id) {
      assert.equal(id, 'avenue');
      connectCalls += 1;
      return saved;
    },
  }, old);

  run('saveFields()');
  await started.promise;
  saved = { ...saved, macId: 'example-macid' };
  const signIn = run('connectConnector("avenue", { reconnect: true })');
  assert.equal(connectCalls, 0);
  olderSave.resolve(old);
  assert.equal(await signIn, true);
  assert.equal(state.settings.macId, 'example-macid');
  assert.equal(rendered.at(-2)[0], 'settings');
  assert.equal(rendered.at(-1)[0], 'connectors');
  assert.equal(rendered.at(-1)[1].macId, 'example-macid');

  $('keep-awake').checked = true;
  await run('saveFields(); saveChain');
  assert.equal(saved.keepAwake, true);
  assert.equal(state.settings.macId, 'example-macid');
});

async function editDuringConnection({ refreshFails = false } = {}) {
  const signedIn = { macId: 'example-macid', enabled: { avenue: true }, keepAwake: false };
  let saved = signedIn;
  const connection = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { state, run } = renderer({
    connect() {
      started.resolve();
      return connection.promise;
    },
    async save(patch) {
      saved = { ...saved, ...patch };
      return saved;
    },
    async initial() {
      if (refreshFails) throw new Error('Settings refresh failed');
      return { settings: saved };
    },
  }, { ...signedIn, macId: '', enabled: { avenue: false } });

  const signIn = run('connectConnector("avenue", { reconnect: true })');
  await started.promise;
  await run('applySettings({ keepAwake: true })');
  connection.resolve(signedIn);
  assert.equal(await signIn, true);
  assert.equal(state.settings.keepAwake, true);
  assert.equal(state.settings.macId, 'example-macid');
  assert.equal(state.settings.enabled.avenue, true);
}

test('an edit can finish during the connection check and its newer settings stay in the renderer', async () => {
  await editDuringConnection();
});

test('a successful connection is reflected even if the settings refresh fails', async () => {
  await editDuringConnection({ refreshFails: true });
});

test('interactive sign-in still refreshes the username when the connection check fails', async () => {
  const failure = new Error('Connection check failed');
  const { $, state, rendered, run } = renderer({
    async connect() { throw failure; },
    async initial() { return { settings: { loncapaUser: 'example-user' } }; },
  }, { loncapaUser: '' });

  await assert.rejects(run('finishInteractiveSignIn("loncapa")'), (error) => error === failure);
  assert.equal(state.settings.loncapaUser, 'example-user');
  assert.equal(rendered.at(-1)[1].loncapaUser, 'example-user');

  const dialog = $('credential-dialog');
  dialog.showModal = () => {};
  $('credential-password').removeAttribute = () => {};
  dialog.classList = { remove() {} };
  $('credential-form').querySelectorAll = () => [];
  const credentials = run('connectSchoolWithCredentials("loncapa")');
  assert.equal($('credential-user').value, 'example-user');
  dialog.onclose();
  await credentials;
});

test('a refused password shakes the credential dialog, retains the username and allows a single retry', async () => {
  const candidate = Promise.withResolvers();
  const saved = { macId: 'fixture-user' };
  const calls = [];
  const { $, state, run } = renderer({
    connect(id, details) {
      calls.push({ id, ...details });
      return calls.length === 1 ? candidate.promise : Promise.resolve(saved);
    },
  }, saved);
  const dialog = $('credential-dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.onclose(); };
  dialog.classList = new Set();
  dialog.classList.remove = (name) => dialog.classList.delete(name);
  const password = $('credential-password');
  password.setAttribute = (key, value) => { password[key] = value; };
  password.removeAttribute = (key) => { delete password[key]; };
  password.focus = () => { password.focused = true; };
  const form = $('credential-form');
  const buttons = [{}, {}];
  form.querySelectorAll = () => buttons;
  const error = $('credential-error');
  run('globalThis.window = { addMenu: { shake: (element) => element.classList.add("shake") } }');
  const connected = run('connectSchoolWithCredentials("avenue", { update: true })');
  const event = { preventDefault() {} };
  password.value = 'sample-rejected';
  form.onsubmit(event);
  form.onsubmit(event);
  assert.equal(calls.length, 1);
  assert.equal(password.value, '');
  assert.ok(buttons.every((button) => button.disabled));
  state.sites = [{ id: 'avenue', auth: { state: 'waiting-mfa', detail: 'Enter 42 in Microsoft Authenticator.' } }];
  run('renderCredentialProgress()');
  assert.equal($('credential-progress').textContent, 'Enter 42 in Microsoft Authenticator.');
  candidate.reject(new Error('Those sign-in details were not accepted.'));
  await new Promise(setImmediate);
  assert.equal(dialog.open, true);
  assert.equal(error.hidden, false);
  assert.match(error.textContent, /not accepted/);
  assert.equal(dialog.classList.has('shake'), true);
  assert.equal(password['aria-invalid'], 'true');
  assert.equal(password.focused, true);
  assert.equal($('credential-user').value, 'fixture-user');
  password.value = 'sample-accepted';
  form.onsubmit(event);
  assert.equal(await connected, saved);
  assert.equal(dialog.open, false);
  assert.deepEqual(calls.map(({ password }) => password), ['sample-rejected', 'sample-accepted']);
});
