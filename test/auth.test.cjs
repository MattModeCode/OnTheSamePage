'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { nextStep, isSignedIn, ENTRY, MICROSOFT_REJECT_MS } = require('../src/auth/flows.cjs');
const { fillAndSubmit } = require('../src/auth/page-scripts.cjs');
const { SignIn } = require('../src/auth/signin.cjs');

const MS = 'https://login.microsoftonline.com/tenant/saml2';
const EMAIL = 'student@mcmaster.ca';
const credentials = { email: EMAIL, password: 'pw', passwordTried: false };
const page = (url, extra = {}) => ({ url, ...extra });

test('recognises signed-in pages for each site', () => {
  assert.equal(isSignedIn('avenue', 'https://avenue.cllmcmaster.ca/d2l/home'), true);
  assert.equal(isSignedIn('avenue', 'https://avenue.cllmcmaster.ca/d2l/login?target=x'), false);
  assert.equal(isSignedIn('echo', 'https://echo360.ca/section/x/home'), true);
  assert.equal(isSignedIn('echo', 'https://echo360.ca/courses'), true, 'the course list is the Echo360 landing page');
  assert.equal(isSignedIn('echo', 'https://login.echo360.ca/login'), false);
  assert.equal(isSignedIn('childsmath', 'https://www.childsmath.ca/childsa/forms/main_intro.php'), true);
  assert.equal(isSignedIn('childsmath', 'https://www.childsmath.ca/?disconnect=1'), false);
  assert.equal(isSignedIn('childsmath', 'https://www.childsmath.ca/childsa/forms/main_login.php'), false);
  assert.equal(isSignedIn('avenue', 'http://avenue.cllmcmaster.ca/d2l/home'), false);
});

test('sends each site to its own sign-in entry', () => {
  assert.deepEqual(nextStep('avenue', page('https://avenue.cllmcmaster.ca/d2l/login'), credentials), { type: 'navigate', url: ENTRY.avenue });
  assert.deepEqual(nextStep('childsmath', page('https://www.childsmath.ca/?disconnect=1'), credentials), { type: 'navigate', url: ENTRY.childsmath });
  assert.equal(nextStep('childsmath', page(ENTRY.childsmath, { cmMacIdLink: true }), credentials).label, 'macid-login');
  const echo = nextStep('echo', page('https://login.echo360.ca/login', { echoEmail: true }), credentials);
  assert.equal(echo.value, EMAIL);
  assert.equal(echo.submit, '#submitBtn');
});

test('walks the Microsoft pages in order', () => {
  assert.equal(nextStep('avenue', page(MS, { msEmail: true }), credentials).value, EMAIL);
  assert.equal(nextStep('avenue', page(MS, { msPassword: true }), credentials).field, 'password');
  assert.equal(nextStep('avenue', page(MS, { kmsi: true }), credentials).label, 'stay-signed-in');
  assert.equal(nextStep('avenue', page(MS, { picker: true }), credentials).type, 'pick-account');
  assert.deepEqual(nextStep('avenue', page(MS, { mfaNumber: '42' }), credentials), { type: 'mfa', number: '42' });
});

test('never submits the password twice in one attempt', () => {
  assert.equal(nextStep('avenue', page(MS, { msPassword: true }), { ...credentials, passwordTried: true }).type, 'wait');
});

test('reports a missing saved password instead of guessing', () => {
  const step = nextStep('avenue', page(MS, { msPassword: true }), { ...credentials, password: '' });
  assert.equal(step.type, 'error');
});

test('stops on a Microsoft error instead of retrying', () => {
  const step = nextStep('avenue', page(MS, { msPassword: true, error: 'Your password is incorrect.' }), credentials);
  assert.equal(step.type, 'error');
});

test('the Microsoft password page still showing well after the password went in is a rejection', () => {
  const tried = { ...credentials, passwordTried: true };
  assert.equal(nextStep('avenue', page(MS, { msPassword: true }), { ...tried, triedFor: MICROSOFT_REJECT_MS - 1000 }).type, 'wait', 'the page gets time to move on');
  const step = nextStep('avenue', page(MS, { msPassword: true }), { ...tried, triedFor: MICROSOFT_REJECT_MS + 1000 });
  assert.equal(step.type, 'error');
  assert.match(step.message, /did not accept the password, or the page changed/);
  assert.equal(nextStep('avenue', page(MS, { msPassword: true, mfaPrompt: true }), { ...tried, triedFor: MICROSOFT_REJECT_MS + 1000 }).type, 'error', 'MFA-like words beside the password box are not MFA');
  assert.equal(nextStep('avenue', page(MS, { mfaNumber: '12' }), { ...tried, triedFor: MICROSOFT_REJECT_MS + 1000 }).type, 'mfa', 'a number shown is MFA');
});

test('every email fill names the host it belongs on', () => {
  assert.equal(nextStep('avenue', page(MS, { msEmail: true }), credentials).host, 'login.microsoftonline.com');
  assert.equal(nextStep('echo', page('https://login.echo360.ca/login', { echoEmail: true }), credentials).host, 'login.echo360.ca');
});

function scriptedRunner(pages, overrides = {}) {
  let clock = 0;
  let index = 0;
  const calls = [];
  const runner = new SignIn({
    execute: async (_site, fn, argument, options) => {
      if (fn.name === 'inspectAuthPage') return pages[Math.min(index++, pages.length - 1)];
      calls.push(options ? { fn: fn.name, argument, options } : { fn: fn.name, argument });
      return true;
    },
    navigate: async (_site, url) => { calls.push({ fn: 'navigate', argument: url }); },
    getCredentials: async () => ({ email: EMAIL, password: 'pw' }),
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    ...overrides,
  });
  return { runner, calls };
}

test('signs in end to end and fills the password only once', async () => {
  const { runner, calls } = scriptedRunner([
    page('https://avenue.cllmcmaster.ca/d2l/login'),
    page(MS, { msEmail: true }),
    page(MS, { msPassword: true }),
    page(MS, { kmsi: true }),
    page('https://avenue.cllmcmaster.ca/d2l/home'),
  ]);
  assert.equal(await runner.ensure('avenue'), true);
  assert.deepEqual(calls.map((call) => call.fn), ['navigate', 'fillAndSubmit', 'fillAndSubmit', 'clickSelector']);
  assert.equal(calls[1].argument.value, EMAIL);
  assert.equal(calls[2].argument.value, 'pw');
  assert.equal(runner.status.avenue.value, 'signed-in');
});

test('a rejected password blocks every site until unblocked', async () => {
  const notes = [];
  const { runner } = scriptedRunner(
    [page(MS, { msPassword: true, error: 'Your password is incorrect.' })],
    { notify: (title) => notes.push(title) },
  );
  assert.equal(await runner.ensure('avenue'), false);
  assert.equal(notes.length, 1);
  assert.equal(await runner.ensure('echo'), false);
  assert.match(runner.status.echo.message, /incorrect/);
  runner.unblock('mcmaster');
  assert.equal(runner.blocked.mcmaster, '');
});

test('notifies once while waiting for phone approval, then times out', async () => {
  const notes = [];
  const { runner } = scriptedRunner(
    [page(MS, { mfaNumber: '17' })],
    { notify: (_title, body) => notes.push(body) },
  );
  assert.equal(await runner.ensure('avenue'), false);
  assert.deepEqual(notes, ['Enter 17 in Microsoft Authenticator.']);
  assert.match(runner.status.avenue.message, /3 minutes/);
});

test('a run that lands on an unknown signed-in page finishes once the server says the session works', async () => {
  let asked = 0;
  const { runner, calls } = scriptedRunner(
    [page('https://avenue.mcmaster.ca/d2l/lp/auth/saml/login')],
    { isSignedIn: async () => { asked += 1; return asked >= 2; } },
  );
  assert.equal(await runner.ensure('avenue'), true);
  assert.equal(runner.status.avenue.value, 'signed-in');
  assert.ok(calls.every((call) => call.fn !== 'fillAndSubmit'));
});

test('the server is never asked on Microsoft credential pages, and a timeout names where it stalled', async () => {
  const logs = [];
  let asked = 0;
  const { runner } = scriptedRunner(
    [page('https://intermediate.example.ca/adfs/ls?SAMLRequest=secret')],
    { isSignedIn: async () => { asked += 1; return false; }, log: (message) => logs.push(message) },
  );
  assert.equal(await runner.ensure('avenue'), false);
  assert.ok(asked > 0);
  assert.ok(logs.some((line) => line.includes('intermediate.example.ca/adfs/ls') && !line.includes('secret')));
  let msAsked = 0;
  const ms = scriptedRunner([page(MS, { mfaNumber: '17' })], { isSignedIn: async () => { msAsked += 1; return true; } });
  assert.equal(await ms.runner.ensure('avenue'), false);
  assert.equal(msAsked, 0);
});

test('asks for setup when no MacID is saved', async () => {
  const { runner } = scriptedRunner([], { getCredentials: async () => ({ email: '', password: '' }) });
  assert.equal(await runner.ensure('avenue'), false);
  assert.equal(runner.status.avenue.value, 'needs-setup');
});

test('concurrent calls share one sign-in attempt', async () => {
  const { runner } = scriptedRunner([page('https://echo360.ca/section/x/home')]);
  const first = runner.ensure('echo');
  const second = runner.ensure('echo');
  assert.equal(first, second);
  assert.equal(await first, true);
});

test('Echo360 opens on the course list, not on one section', () => {
  const { SITES } = require('../src/sites.cjs');
  assert.equal(SITES.echo.home, 'https://echo360.ca/courses');
});

const LC = 'https://loncapa.physics.mcmaster.ca/adm/roles';
const lcCredentials = { email: 'student1', password: 'pw', domain: 'macphys', passwordTried: false };

test('LON-CAPA state comes from the page, and its password goes only into its own form', async () => {
  assert.equal(isSignedIn('loncapa', LC), false, 'a signed-out /adm page serves the login form at the same URL');
  assert.deepEqual(nextStep('loncapa', page('https://example.com/'), lcCredentials), { type: 'navigate', url: ENTRY.loncapa });
  assert.equal(nextStep('loncapa', page(LC, { lcLogin: true }), lcCredentials).field, 'loncapa');
  assert.equal(nextStep('loncapa', page(LC, { lcLogin: true }), { ...lcCredentials, passwordTried: true }).type, 'wait');
  assert.equal(nextStep('loncapa', page(LC, { lcLogin: true }), { ...lcCredentials, passwordTried: true, triedFor: 20000 }).type, 'error', 'the form still showing means the password was refused');
  assert.equal(nextStep('loncapa', page(LC, { lcLogin: true }), { ...lcCredentials, password: '' }).type, 'error');
  assert.equal(nextStep('loncapa', page(LC, { lcError: 'bad' }), lcCredentials).type, 'error');
  assert.equal(nextStep('loncapa', page(LC, { ready: true }), lcCredentials).type, 'done');

  const { runner, calls } = scriptedRunner([page(LC, { lcLogin: true }), page(LC, { ready: true })], {
    getCredentials: async (site) => (site === 'loncapa' ? { email: 'student1', password: 'lc-pw', domain: 'macphys' } : { email: EMAIL, password: 'pw' }),
  });
  assert.equal(await runner.ensure('loncapa'), true);
  assert.deepEqual(calls, [{ fn: 'fillLoncapa', argument: { username: 'student1', password: 'lc-pw', domain: 'macphys', host: 'loncapa.physics.mcmaster.ca' }, options: { host: 'loncapa.physics.mcmaster.ca' } }]);
});

test('a LON-CAPA password is submitted once, then a lingering form blocks retries', async () => {
  const { runner, calls } = scriptedRunner([page(LC, { lcLogin: true })], {
    getCredentials: async () => ({ email: 'student1', password: 'wrong', domain: 'macphys' }),
  });
  assert.equal(await runner.ensure('loncapa'), false);
  assert.equal(calls.filter((call) => call.fn === 'fillLoncapa').length, 1);
  assert.match(runner.blocked.loncapa, /did not accept/);
  assert.equal(await runner.ensure('loncapa'), false);
  assert.equal(calls.filter((call) => call.fn === 'fillLoncapa').length, 1, 'blocked until a new password is saved');
});

test('a rejected LON-CAPA password does not block the McMaster sites', async () => {
  const { runner } = scriptedRunner([page(LC, { lcError: 'LON-CAPA rejected the username or password.' })]);
  assert.equal(await runner.ensure('loncapa'), false);
  assert.match(runner.blocked.loncapa, /LON-CAPA/);
  assert.equal(runner.blocked.mcmaster, '');
});

test('an unrecognised Microsoft rejection: the password goes in once, then the account is blocked', async () => {
  const notes = [];
  const { runner, calls } = scriptedRunner([page(MS, { msEmail: true }), page(MS, { msPassword: true })], { notify: (title) => notes.push(title) });
  assert.equal(await runner.ensure('avenue'), false);
  assert.equal(calls.filter((call) => call.argument?.value === 'pw').length, 1);
  assert.equal(runner.submitted.avenue, true, 'the run says it submitted the password');
  assert.match(runner.blocked.mcmaster, /did not accept the password, or the page changed/);
  assert.equal(notes.length, 1);
  assert.equal(await runner.ensure('echo'), false);
  assert.equal(calls.filter((call) => call.argument?.value === 'pw').length, 1, 'never resubmitted');
});

test('a run that submitted the password and then timed out without MFA blocks the account', async () => {
  const { runner } = scriptedRunner([page(MS, { msPassword: true }), page(MS)]);
  assert.equal(await runner.ensure('avenue'), false);
  assert.match(runner.blocked.mcmaster, /did not finish after the password went in/);

  const mfa = scriptedRunner([page(MS, { msPassword: true }), page(MS, { mfaNumber: '5' })]);
  assert.equal(await mfa.runner.ensure('avenue'), false);
  assert.equal(mfa.runner.blocked.mcmaster, '', 'an unanswered approval is not a rejection');
  assert.match(mfa.runner.status.avenue.message, /3 minutes/);
});

test('the email is filled only on its own sign-in host', async () => {
  const { runner, calls } = scriptedRunner([]);
  const step = nextStep('avenue', page(MS, { msEmail: true }), credentials);
  assert.equal(await runner.act('avenue', step, page('https://evil.example/login'), credentials), false);
  assert.equal(await runner.act('avenue', { ...step, host: undefined }, page(MS), credentials), false, 'a fill without a host is refused');
  assert.deepEqual(calls, [], 'nothing ran');
  await runner.act('avenue', step, page(MS), credentials);
  assert.deepEqual(calls[0].options, { host: 'login.microsoftonline.com' });
  assert.equal(calls[0].argument.host, 'login.microsoftonline.com');

  // The page script checks the live location itself.
  const saved = { location: globalThis.location, document: globalThis.document };
  let typed = false;
  globalThis.document = { querySelector: () => { typed = true; return null; } };
  try {
    globalThis.location = { protocol: 'https:', hostname: 'evil.example' };
    assert.equal(fillAndSubmit({ selector: 'input', value: EMAIL, submit: '#go', host: 'login.microsoftonline.com' }), false);
    globalThis.location = { protocol: 'http:', hostname: 'login.microsoftonline.com' };
    assert.equal(fillAndSubmit({ selector: 'input', value: EMAIL, submit: '#go', host: 'login.microsoftonline.com' }), false);
    assert.equal(typed, false, 'the page was not touched');
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
  }
});

test('a marker that cannot be saved means nothing is typed; a fill that never ran clears it', async () => {
  const failing = scriptedRunner([page(MS, { msPassword: true })], { onPending: async () => { throw new Error('disk full'); } });
  await assert.rejects(failing.runner.ensure('avenue'), /nothing was typed/);
  assert.equal(failing.calls.length, 0);
  assert.equal(failing.runner.submitted.avenue, false);

  const saved = [];
  let ran = false;
  const { runner } = scriptedRunner([page(MS, { msPassword: true }), page(MS, { mfaNumber: '1' })], {
    onPending: async (markers) => { saved.push(markers); },
    execute: async (_site, fn) => {
      if (fn.name === 'inspectAuthPage') return ran ? page(MS, { mfaNumber: '1' }) : page(MS, { msPassword: true });
      ran = true;
      return false; // the window says the script never ran
    },
  });
  await runner.ensure('avenue');
  assert.equal(runner.submitted.avenue, false);
  assert.ok(Number.isFinite(saved[0].mcmaster));
  assert.deepEqual(saved[1], {}, 'cleared at once');
  assert.equal(runner.blocked.mcmaster, '');
});

test('blocking an account twice in one run notifies once', async () => {
  const notes = [];
  const { runner } = scriptedRunner([], { notify: (_title, body) => notes.push(body) });
  await runner.blockUnfinished('avenue');
  await runner.blockUnfinished('avenue');
  assert.equal(notes.length, 1);
  assert.match(runner.blocked.mcmaster, /Automatic sign-in is paused/);
});

test('a LON-CAPA form that lingers after the password says how to resume', () => {
  const step = nextStep('loncapa', page(LC, { lcLogin: true }), { ...lcCredentials, passwordTried: true, triedFor: 20000 });
  assert.equal(step.unclear, true);
  assert.match(step.message, /Save your password again in Settings \(even if unchanged\)/);
});
