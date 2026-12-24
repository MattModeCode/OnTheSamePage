'use strict';

// Keeps every site signed in without ever showing it. The server is asked whether a session is alive
// (probe.cjs); when it is not, the existing SignIn state machine drives a hidden window through the
// sign-in pages. Every Electron and clock dependency is injected, so the whole policy is tested with fakes.
//
// Status contract, per site: { state, detail, mfaNumber, checkedAt }.
//   unknown      not checked yet, or the site could not be reached
//   signed-in    the server answered as signed in
//   signed-out   the server answered as signed out; detail says why a sign-in failed, or when it will try again
//   signing-in   a hidden window is signing in
//   waiting-mfa  waiting for phone approval; mfaNumber is the number to enter, if there is one
//   blocked      needs the person: a rejected password (the whole account) or a sign-in the site did not honour.
//                Automatic sign-in stops. For a rejected password, pressing Sign in (signInNow) shows the sign-in
//                window rather than sending the same password again; saving a new password lifts the block.
//                For a site that did not honour a sign-in, pressing Sign in tries again.
//   disabled     the site is off in Settings. Derived when read, never stored; signInNow and
//                showSignInWindow refuse it.

const { SignIn, TIMEOUT_MS: SIGN_IN_TIMEOUT_MS } = require('../auth/signin.cjs');
const { ENTRY } = require('../auth/flows.cjs');
const { SITES, onSite, usesOwnPages, accountFor } = require('../sites.cjs');
const { classify, probeUrl, isLoginUrl, looksLikeSignInContent, isHtml } = require('./probe.cjs');
const { SessionExpired } = require('./expired.cjs');

const MINUTE_MS = 60 * 1000;
const KEEP_ALIVE_MS = 10 * MINUTE_MS;
const FIRST_RETRY_MS = 15 * MINUTE_MS;
const LATER_RETRY_MS = 30 * MINUTE_MS;
// Automatic sign-ins may buzz a phone for approval, so every one of them waits for the day.
const DAY_STARTS_HOUR = 8;
const DAY_ENDS_HOUR = 23;
const QUIET_DETAIL = `Signs in again at ${DAY_STARTS_HOUR}:00.`;
// Timers can fire a moment early; a retry due within this is due.
const CLOCK_TOLERANCE_MS = 1000;
// One page script or navigation that never answers must not freeze a sign-in run.
const CALL_TIMEOUT_MS = 20 * 1000;
const RUN_MARGIN_MS = 30 * 1000;
// SignIn decides "done" from the URL; the session cookie can land a moment later, so the server is asked twice.
const SETTLE_MS = 3000;
// How long a hidden window waits for another school's single sign-on to finish by itself.
const OWN_PAGES_LIMIT_MS = 30 * 1000;
const BODY_LIMIT = 256 * 1024;
// A saved back-off further ahead than this is a broken file, not a wait.
const MAX_SAVED_WAIT_MS = 24 * 60 * MINUTE_MS;
const MAX_SAVED_FAILURES = 100;
const ACCOUNTS = Object.freeze(['mcmaster', 'loncapa']);

const entryFor = (site) => (usesOwnPages(site) ? SITES[site].home : ENTRY[site] || SITES[site].home);
const titleOf = (site) => SITES[site]?.title || site;
const EMPTY_STATUS = Object.freeze({ state: 'unknown', detail: '', mfaNumber: '', checkedAt: null });

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// The retry back-off saved before a restart, as { account: { failures, at } }. Timers are armed by start().
function cleanBackoff(saved, nowMs) {
  if (!isRecord(saved)) return {};
  const valid = (entry) => isRecord(entry) && Number.isInteger(entry.failures) && entry.failures > 0 && Number.isFinite(entry.at);
  return Object.fromEntries(ACCOUNTS.filter((account) => valid(saved[account])).map((account) => [account, {
    failures: Math.min(saved[account].failures, MAX_SAVED_FAILURES),
    at: Math.min(saved[account].at, nowMs + MAX_SAVED_WAIT_MS),
    timer: null,
  }]));
}

function isDaytime(at) {
  const hour = new Date(at).getHours();
  return hour >= DAY_STARTS_HOUR && hour < DAY_ENDS_HOUR;
}

// The earliest moment at or after `at` that falls inside the day (08:00 to 23:00 local time).
function nextDaytime(at) {
  if (isDaytime(at)) return at;
  const date = new Date(at);
  const hour = date.getHours();
  const morning = new Date(date.getFullYear(), date.getMonth(), date.getDate() + (hour >= DAY_ENDS_HOUR ? 1 : 0), DAY_STARTS_HOUR);
  return morning.getTime();
}

// The error a sync job reports when it cannot get a session: "offline" and "needs you" read differently.
function signInProblem(site, status) {
  const title = titleOf(site);
  if (status.state === 'unknown') return new Error(`Could not reach ${title} to check the sign-in. It will try again.`);
  if (status.state === 'blocked') return new Error(`${title} needs you: ${status.detail}`);
  const detail = String(status.detail || '').replace(/\.$/, '');
  return new Error(`${title} needs you to sign in${detail ? `: ${detail}` : ''}. Press Sign in on the Board.`);
}

// Runs a job; when the session ends part-way, signs in once and runs it one more time.
async function retryOnExpiry(run, reauthenticate) {
  try {
    return await run();
  } catch (error) {
    if (!error?.expired) throw error;
    await reauthenticate(error);
    return run();
  }
}

function createSessionManager(deps) {
  const {
    createHiddenWindow, fetchFn, getCredentials,
    notify = () => {}, log = () => {}, now = Date.now,
    setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (handle) => clearTimeout(handle),
    isEnabled = () => true, isSyncOnly = () => false, isBusy = () => false, sleep,
    // A rejected password survives a restart: the saved messages per account, and where to save them.
    rejected = {}, saveRejected = () => {},
    // The retry back-off survives a restart too, so a relaunch never cuts a wait short.
    backoff = {}, saveBackoff = () => {},
    // Accounts whose password went in during a run that never finished (a quit, crash or reboot mid-run).
    pending = {}, savePending = () => {},
  } = deps;
  const pause = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const siteIds = Object.keys(SITES);
  const listeners = new Set();
  const runs = new Map(); // site -> { promise, manual }: the ensure() everyone shares
  const active = new Map(); // site -> { sawMfa } while SignIn drives it
  const windows = new Map(); // site -> { handle, ready, shown }
  const locks = { mcmaster: Promise.resolve(), brightspace: Promise.resolve(), loncapa: Promise.resolve() };
  let statuses = {};
  let retries = cleanBackoff(backoff, now()); // account -> { failures, at, timer }
  let backoffWrites = Promise.resolve();
  let blockWrites = Promise.resolve();
  let pendingWrites = Promise.resolve();
  let stuck = {}; // site -> why automatic sign-in stopped: SignIn finished but the server still said signed out
  // account -> the last sign-in run that finished. Waiters compare seq to learn whether one ran while they waited.
  let lastRun = { mcmaster: { seq: 0, ok: false, detail: '' }, brightspace: { seq: 0, ok: false, detail: '' }, loncapa: { seq: 0, ok: false, detail: '' } };
  // The seq of the latest full (not follow-on) run that signed in, per account.
  let lastFullOk = { mcmaster: 0, brightspace: 0, loncapa: 0 };
  let keepAliveTimer = null;
  let keepAliveRun = null;
  let started = false;
  let stopped = false;
  // Bumped by start() and stop(), so a keep-alive armed before either never re-arms afterwards.
  let generation = 0;

  const stored = (site) => statuses[site] || EMPTY_STATUS;

  function status(site) {
    const current = stored(site);
    if (!isEnabled(site)) return { ...current, state: 'disabled' };
    if (current.state === 'blocked' && isBlocked(accountFor(site))) return { ...current, passwordPaused: true };
    return current;
  }

  function setStatus(site, patch) {
    const previous = stored(site);
    const next = { ...previous, ...(patch.state && { actionRequired: false }), ...patch };
    if (['state', 'detail', 'mfaNumber', 'checkedAt', 'actionRequired'].every((key) => previous[key] === next[key])) return;
    statuses = { ...statuses, [site]: next };
    const shown = status(site);
    for (const listener of listeners) {
      try { listener(site, shown); } catch (error) { log(`Session listener failed: ${error.message}`, 'error'); }
    }
  }

  function within(promise, ms, message) {
    let timer = null;
    const limit = new Promise((_, reject) => { timer = setTimer(() => reject(new Error(message)), ms); });
    return Promise.race([promise, limit]).finally(() => clearTimer(timer));
  }

  const without = (object, key) => { const { [key]: _dropped, ...rest } = object; return rest; };
  const isBlocked = (account) => Boolean(signIn.blocked[account]);
  const blockReason = (site) => signIn.blocked[accountFor(site)] || stuck[site] || '';

  function markBlocked(site) {
    setStatus(site, { state: 'blocked', detail: blockReason(site), mfaNumber: '' });
  }

  // Applies a probe result. It never overwrites a run in progress, and 'unknown' never erases a known problem.
  function record(site, state) {
    const checkedAt = now();
    const previous = stored(site);
    if (active.has(site)) { setStatus(site, { checkedAt }); return; }
    if (state === 'signed-in') {
      stuck = without(stuck, site);
      setStatus(site, { state, detail: '', mfaNumber: '', checkedAt });
      settleRetry(accountFor(site));
      return;
    }
    if (state === 'unknown') {
      if (previous.state === 'blocked' || previous.actionRequired) { setStatus(site, { checkedAt }); return; }
      setStatus(site, { state, detail: `Could not reach ${titleOf(site)}.`, mfaNumber: '', checkedAt });
      return;
    }
    if (blockReason(site)) { setStatus(site, { checkedAt }); markBlocked(site); return; }
    // A failed run's reason ("Approval not answered") stays until the site is signed in again.
    const stillSignedOut = previous.state === 'signed-out';
    setStatus(site, {
      state: 'signed-out', detail: stillSignedOut ? previous.detail : '', mfaNumber: '', checkedAt,
      actionRequired: stillSignedOut && previous.actionRequired === true,
    });
  }

  async function readProbe(site) {
    try {
      const response = await fetchFn(SITES[site].partition, probeUrl(site), { credentials: 'include', redirect: 'follow' });
      const body = String(await response.text()).slice(0, BODY_LIMIT);
      return { ok: response.ok, status: response.status, url: response.url, contentType: response.headers?.get?.('content-type') || '', body };
    } catch (error) {
      return { error: error?.message || 'Request failed' };
    }
  }

  async function probe(site) {
    const state = classify(site, await readProbe(site));
    record(site, state);
    return state;
  }

  // ---- Hidden sign-in windows ----

  function openWindow(site) {
    const existing = windows.get(site);
    if (existing && !existing.handle.isDestroyed()) return existing;
    const handle = createHiddenWindow({ site, partition: SITES[site].partition, url: entryFor(site) });
    const entry = { handle, ready: Promise.resolve(handle.ready).catch(() => {}), shown: false };
    windows.set(site, entry);
    handle.onClosed?.(() => {
      if (windows.get(site)?.handle !== handle) return;
      const { shown: wasShown, connecting } = windows.get(site);
      windows.delete(site);
      // The person may have signed in by hand in the window they were shown.
      if (wasShown && !connecting && !active.has(site)) void refreshAccount(site);
    });
    return entry;
  }

  // A run's window goes away when the run does, unless the person asked to see it.
  function closeWindow(site) {
    const entry = windows.get(site);
    if (!entry || entry.shown) return;
    windows.delete(site);
    try { if (!entry.handle.isDestroyed()) entry.handle.destroy(); } catch (error) { log(`${titleOf(site)}: could not close the sign-in window (${error.message}).`, 'error'); }
  }

  // Resolves false when the script never ran (stopped, no run, the page never loaded), so SignIn can tell
  // "nothing was typed" from a script that started and then failed or hung.
  async function inWindow(site, action) {
    if (stopped || (!active.has(site) && !windows.get(site)?.shown)) return false;
    const entry = openWindow(site);
    const loaded = await within(entry.ready, CALL_TIMEOUT_MS, 'The sign-in page did not load.').then(() => true, () => false);
    if (!loaded) return false;
    return within(Promise.resolve().then(() => action(entry.handle)), CALL_TIMEOUT_MS, 'The sign-in page did not respond.');
  }

  function onSignInStatus(site, value) {
    const run = active.get(site);
    if (!run) return;
    if (value.value === 'waiting-mfa') {
      active.set(site, { ...run, sawMfa: true });
      setStatus(site, { state: 'waiting-mfa', detail: value.message, mfaNumber: value.mfaNumber || '' });
    } else if (value.value === 'signing-in') {
      setStatus(site, { state: 'signing-in', detail: 'Signing in', mfaNumber: '' });
    }
  }

  const signIn = new SignIn({
    // `options.host` makes the window check its live URL before running a script that carries a password.
    execute: (site, fn, argument, options) => inWindow(site, (handle) => handle.execute(fn, argument, options)),
    navigate: (site, url) => inWindow(site, (handle) => handle.navigate(url)).catch(() => {}),
    isSignedIn: async (site) => classify(site, await readProbe(site)) === 'signed-in',
    getCredentials, notify, log, now, sleep,
    onStatus: onSignInStatus,
    blocked: rejected,
    pending,
    // Writes go one at a time, in order. A block's write never rejects (it is logged); a marker's does, so
    // SignIn types nothing when it cannot be saved.
    onBlocked: (blocked) => {
      blockWrites = blockWrites.then(() => saveRejected(blocked))
        .catch((error) => log(`Could not save the sign-in block: ${error.message}`, 'error'));
      return blockWrites;
    },
    onPending: (markers) => {
      const write = pendingWrites.then(() => savePending(markers));
      pendingWrites = write.catch(() => {});
      return write;
    },
  });
  signIn.settleRecovered().catch((error) => log(`Could not save the sign-in block: ${error.message}`, 'error'));

  // ---- Retry policy after a failed automatic run ----

  // Written in order, one at a time, so an older back-off never lands after a newer one.
  function persistRetries() {
    const snapshot = Object.fromEntries(Object.entries(retries).map(([account, { failures, at }]) => [account, { failures, at }]));
    backoffWrites = backoffWrites.then(() => saveBackoff(snapshot))
      .catch((error) => log(`Could not save the sign-in back-off: ${error.message}`, 'error'));
  }

  function clearRetry(account) {
    if (!retries[account]) return;
    clearTimer(retries[account].timer);
    retries = without(retries, account);
    persistRetries();
  }

  // Once every site on the account is signed in, the back-off starts over. Anything less (a run in
  // progress, a site that could not be reached) keeps it, so a blip never cuts a wait short.
  function settleRetry(account) {
    const settled = siteIds.every((site) => accountFor(site) !== account || !isEnabled(site) || stored(site).state === 'signed-in');
    if (settled) clearRetry(account);
  }

  function armRetry(account, failures, at) {
    const previous = retries[account];
    if (previous) clearTimer(previous.timer);
    const timer = setTimer(() => (stopped
      ? undefined
      : retryAccount(account).catch((error) => log(`Sign-in retry failed: ${error.message}`, 'error'))), Math.max(0, at - now()));
    retries = { ...retries, [account]: { failures, at, timer } };
    if (previous?.failures !== failures || previous?.at !== at) persistRetries();
  }

  function scheduleRetry(account) {
    if (stopped) return;
    const failures = (retries[account]?.failures || 0) + 1;
    armRetry(account, failures, nextDaytime(now() + (failures === 1 ? FIRST_RETRY_MS : LATER_RETRY_MS)));
  }

  const retryDue = (account) => !retries[account] || now() + CLOCK_TOLERANCE_MS >= retries[account].at;
  const quietHours = () => !isDaytime(now() + CLOCK_TOLERANCE_MS);

  function retryAccount(account) {
    const pending = retries[account];
    // A timer that fired well before its time waits out the rest rather than being lost.
    if (pending && !retryDue(account)) { armRetry(account, pending.failures, pending.at); return Promise.resolve([]); }
    const due = siteIds.filter((site) => accountFor(site) === account && isEnabled(site) && !isSyncOnly(site) && stored(site).state === 'signed-out');
    return Promise.all(due.map((site) => ensure(site, { automatic: true })));
  }

  // True, after setting the status that says why, when a sign-in may not start now. A rejected password
  // stops everything; the rest only limit automatic attempts.
  function refuses(site, automatic) {
    if (isBlocked(accountFor(site))) { markBlocked(site); return true; }
    if (!automatic) return false;
    if (stuck[site]) { markBlocked(site); return true; }
    if (quietHours()) {
      setStatus(site, { state: 'signed-out', detail: QUIET_DETAIL, mfaNumber: '', actionRequired: true });
      return true;
    }
    return !retryDue(accountFor(site));
  }

  // ---- Sign-in runs ----

  // One sign-in per account at a time: the McMaster sites expire together, and three parallel runs
  // would fill the password three times and send three approval requests.
  function withAccountLock(account, task) {
    const run = locks[account].then(task);
    locks[account] = run.catch(() => {});
    return run;
  }

  // Drives SignIn in a hidden window, once, and returns what the server says afterwards, with whether MFA
  // was asked for. One SignIn pass submits the password at most once and asks for approval at most once.
  async function drive(site, options) {
    active.set(site, { sawMfa: false });
    try {
      const finished = await within(signIn.ensure(site, options), SIGN_IN_TIMEOUT_MS + RUN_MARGIN_MS, 'Sign-in did not finish.').catch(() => false);
      let state = finished ? await probe(site) : 'signed-out';
      if (finished && state === 'signed-out') {
        await pause(SETTLE_MS);
        state = await probe(site);
      }
      return { state, finished, sawMfa: Boolean(active.get(site)?.sawMfa) };
    } finally {
      active.delete(site);
      closeWindow(site);
    }
  }

  // Another school's pages: nothing is typed. A single sign-on that is still alive finishes by itself.
  async function driveOwnPages(site) {
    active.set(site, { sawMfa: false });
    setStatus(site, { state: 'signing-in', detail: 'Signing in', mfaNumber: '' });
    try {
      openWindow(site);
      let state = 'signed-out';
      for (let waited = 0; waited < OWN_PAGES_LIMIT_MS && state !== 'signed-in' && !stopped; waited += SETTLE_MS) {
        await pause(SETTLE_MS);
        state = await probe(site);
      }
      return state;
    } finally {
      active.delete(site);
      closeWindow(site);
    }
  }

  // One quiet try, then it waits for the person: loading the page again and again could keep asking their phone.
  async function attemptOwnPages(site) {
    const state = await driveOwnPages(site);
    record(site, state);
    if (state === 'signed-in') { log(`${titleOf(site)}: signed in.`, 'success'); return true; }
    if (state === 'unknown' || stopped) return false;
    stuck = { ...stuck, [site]: 'Your school asks you to sign in again.' };
    markBlocked(site);
    log(`${titleOf(site)}: ${stuck[site]}`, 'error', { audience: 'user', category: 'needs-you', message: `${titleOf(site)} needs you: ${stuck[site]}` });
    return false;
  }

  // The run handed over the password and ended neither signed in nor at MFA: the password may have been
  // refused in words SignIn does not know, so it is never sent again without the person.
  function unfinishedSubmission(site, run) {
    return Boolean(signIn.submitted[site]) && !run.sawMfa && signIn.status[site]?.value !== 'signed-in';
  }

  function failureDetail(site, sawMfa) {
    const said = signIn.status[site] || {};
    if (said.value === 'needs-setup') return { detail: said.message, retry: false };
    if (sawMfa) return { detail: 'Approval not answered', retry: true };
    return { detail: said.message || 'Sign-in did not finish.', retry: true };
  }

  // Every real attempt goes through here, and its outcome is what waiters on the account take as theirs.
  async function signInRun(site, options = {}) {
    const account = accountFor(site);
    let ok = false;
    try {
      ok = await attemptSignIn(site, options);
      return ok;
    } finally {
      // Only a plain signed-out reason ("Approval not answered") is passed on; a block names its own site.
      const detail = !ok && stored(site).state === 'signed-out' ? stored(site).detail : '';
      const seq = lastRun[account].seq + 1;
      lastRun = { ...lastRun, [account]: { seq, ok, detail } };
      if (ok && !options.ssoOnly) lastFullOk = { ...lastFullOk, [account]: seq };
    }
  }

  async function attemptSignIn(site, options) {
    const account = accountFor(site);
    stuck = without(stuck, site);
    if (usesOwnPages(site)) return attemptOwnPages(site);
    const run = await drive(site, options);
    // The server has the last word; SignIn's "done" only means the URL looked right.
    // Probes made during the run left the status alone, so the result is recorded now.
    const state = run.state === 'signed-in' ? run.state : await probe(site);
    if (state === 'signed-in') record(site, state);
    if (account === 'mcmaster') await probeSiblings(site);
    if (state === 'signed-in') {
      clearRetry(account);
      log(`${titleOf(site)}: signed in.`, 'success');
      return true;
    }
    if (isBlocked(account)) { markBlocked(site); return false; }
    // Ahead of 'unknown': otherwise the next keep-alive would find no back-off and send the password again.
    if (unfinishedSubmission(site, run)) {
      await signIn.blockUnfinished(site);
      markBlocked(site);
      return false;
    }
    if (state === 'unknown') return false;
    if (signIn.status[site]?.value === 'signed-in') {
      // The pages say signed in and the server does not: retrying would only ask for approval again.
      stuck = { ...stuck, [site]: `Signed in, but ${titleOf(site)} still reports signed out.` };
      markBlocked(site);
      log(`${titleOf(site)}: ${stuck[site]} Automatic sign-in waits until you press Sign in.`, 'error', { audience: 'user', category: 'needs-you', message: `${titleOf(site)} needs you: ${stuck[site]}` });
      return false;
    }
    const { detail, retry } = failureDetail(site, run.sawMfa);
    setStatus(site, { state: 'signed-out', detail, mfaNumber: '', actionRequired: !retry || run.sawMfa });
    log(`${titleOf(site)}: not signed in (${detail}).`, 'error');
    // A follow-on that found no Microsoft session adds no back-off: the next check runs a full sign-in.
    if (retry && !options?.ssoOnly) scheduleRetry(account);
    return false;
  }

  // One Microsoft sign-in can cover every McMaster site, so the others are asked again afterwards.
  function probeSiblings(site) {
    const siblings = siteIds.filter((other) => other !== site && accountFor(other) === accountFor(site) && isEnabled(other) && !active.has(other) && !isSyncOnly(other));
    return Promise.all(siblings.map(probe));
  }

  async function refreshAccount(site) {
    const state = await probe(site);
    if (accountFor(site) === 'mcmaster') await probeSiblings(site);
    if (state === 'signed-in') clearRetry(accountFor(site));
    return state;
  }

  // A sign-in on this account finished while this one waited. Its outcome is the answer, so one burst
  // (a saved password, a retry, a keep-alive) never asks the phone twice.
  async function answerFromRun(site, last) {
    if (blockReason(site)) markBlocked(site);
    else if (stored(site).state === 'signed-out' && last.detail) setStatus(site, { detail: last.detail, mfaNumber: '' });
    return false;
  }

  async function ensureOnce(site) {
    const account = accountFor(site);
    // Read when needed, not once: a press can join this run and lift its automatic limits.
    const automatic = () => !runs.get(site)?.manual;
    const seen = lastRun[account].seq;
    const first = await probe(site);
    if (first === 'signed-in') return true;
    if (first === 'unknown') return false;
    if (refuses(site, automatic())) return false;
    return withAccountLock(account, async () => {
      if (stopped) return false;
      const last = lastRun[account];
      // Only a full run that succeeded since this one began opens a follow-on; a sibling's failed follow-on
      // says nothing about the Microsoft session.
      const followOn = lastFullOk[account] > seen;
      if (last.seq !== seen && !followOn) return answerFromRun(site, last);
      // A sibling's run signed in to Microsoft, but each site still finishes its own hop (Brightspace's D2L needs its
      // own SAML answer). With Microsoft already signed in, this run normally needs no password or approval.
      if (followOn && (await probe(site)) === 'signed-in') return true;
      if (refuses(site, automatic())) return false;
      // A follow-on never types the password or asks the phone: one burst asks at most once.
      return signInRun(site, { ssoOnly: followOn });
    });
  }

  // `automatic` runs (timers, sync jobs) keep to the daytime and the retry schedule; a manual one does not.
  // Neither retries a rejected password: that waits for unblock() or signInNow().
  function ensure(site, { automatic = false } = {}) {
    if (!SITES[site]) return Promise.reject(new Error('Unknown site.'));
    const existing = runs.get(site);
    if (existing) {
      if (!automatic && !existing.manual) runs.set(site, { ...existing, manual: true });
      return existing.promise;
    }
    const promise = ensureOnce(site)
      .catch((error) => { log(`${titleOf(site)}: sign-in check failed (${error.message}).`, 'error'); return false; })
      .finally(() => runs.delete(site));
    runs.set(site, { promise, manual: !automatic });
    return promise;
  }

  function requireEnabled(site) {
    if (!SITES[site]) throw new Error('Unknown site.');
    if (!isEnabled(site)) throw new Error(`${titleOf(site)} is off. Turn it on in Settings first.`);
  }

  // The person pressed Sign in. A rejected password is not sent again: they get the sign-in window to sign
  // in by hand. Saving a new password lifts the block (unblock), so a block still here means none was saved.
  function signInNow(site) {
    requireEnabled(site);
    if (isBlocked(accountFor(site))) {
      showSignInWindow(site);
      markBlocked(site);
      return Promise.resolve(false);
    }
    return ensure(site);
  }

  // Another computer asked for a sign-in. It is not a press here, so it keeps every automatic limit: the
  // daytime window and the retry back-off. A rejected password or a stuck site stays blocked and is skipped,
  // so a flood of requests can never turn into repeated failed sign-ins or phone prompts.
  function signInForPeer(site) {
    requireEnabled(site);
    if (blockReason(site)) { markBlocked(site); return Promise.resolve(false); }
    return ensure(site, { automatic: true });
  }

  function keepAlive() {
    if (keepAliveRun) return keepAliveRun;
    keepAliveRun = (async () => {
      // A site whose sync is running is skipped: the sync notices an ended session itself.
      const enabled = siteIds.filter((site) => isEnabled(site) && !isBusy(site) && !isSyncOnly(site));
      const states = await Promise.all(enabled.map(async (site) => [site, await probe(site)]));
      await Promise.all(states.filter(([, state]) => state === 'signed-out').map(([site]) => ensure(site, { automatic: true })));
    })().finally(() => { keepAliveRun = null; });
    return keepAliveRun;
  }

  // Requests made on a site's session. A sign-in page in place of content means the session ended.
  async function fetchThrough(site, url, init) {
    if (!SITES[site]) throw new Error('Unknown site.');
    const response = await fetchFn(SITES[site].partition, url, init);
    let expired = isLoginUrl(response.url);
    // Only HTML is inspected, through a copy, so file downloads stream untouched. Only a site's own sign-in
    // markers count: course content can carry a password form of its own.
    if (!expired && isHtml(response.headers?.get?.('content-type'))) {
      expired = looksLikeSignInContent(site, String(await response.clone().text()).slice(0, BODY_LIMIT));
    }
    if (!expired) return response;
    record(site, 'signed-out');
    throw new SessionExpired(titleOf(site));
  }

  function showSignInWindow(site) {
    requireEnabled(site);
    const entry = openWindow(site);
    windows.set(site, { ...entry, shown: true });
    entry.handle.show();
  }

  // Closing the window ends the connect() that is waiting on it.
  function closeSignInWindow(site) {
    const entry = windows.get(site);
    if (entry && !entry.handle.isDestroyed()) entry.handle.destroy();
  }

  function connectWithCredentials(site, credentials, saveVerified) {
    requireEnabled(site);
    const account = accountFor(site);
    return withAccountLock(account, async () => {
      if (stopped) throw new Error('Sign-in stopped. Try again.');
      if ([...windows].some(([id, entry]) => accountFor(id) === account && entry.shown)) {
        throw new Error('Close the provider’s sign-in window and try again.');
      }
      const previous = stored(site);
      try {
        const { state, finished } = await drive(site, { credentials });
        if (!finished || state !== 'signed-in') {
          const result = signIn.status[site];
          throw new Error(result?.value === 'error' ? result.message : 'Could not verify your sign-in. Try again.');
        }
        await saveVerified();
        signIn.unblock(account);
        clearRetry(account);
        record(site, state);
        if (account === 'mcmaster') void probeSiblings(site).catch(() => log('Could not refresh related sign-in status.', 'error'));
      } catch (error) {
        setStatus(site, previous);
        throw error;
      }
    });
  }

  async function connect(site, { showWindow = true } = {}) {
    requireEnabled(site);
    if ((await probe(site)) === 'signed-in') return true;
    if (!showWindow) return false;
    const entry = openWindow(site);
    windows.set(site, { ...entry, shown: true, connecting: true });
    return new Promise((resolve) => {
      let verifying = false;
      // A page that loads during a check is checked afterwards: it may be the one that finished the sign-in.
      let again = false;
      const verify = async (closing = false) => {
        if (verifying && !closing) { again = true; return; }
        verifying = true;
        again = false;
        try {
          if ((await refreshAccount(site)) === 'signed-in') {
            again = false;
            resolve(true);
            entry.handle.destroy();
          } else if (closing) resolve(false);
        } catch {
          if (closing) resolve(false);
        } finally {
          verifying = false;
          if (again) void verify();
        }
      };
      entry.handle.onClosed(() => { void verify(true); });
      entry.handle.onLoaded?.((url) => { if (onSite(SITES[site], url)) void verify(); });
      entry.handle.show();
    });
  }

  function unblock(account) {
    signIn.unblock(account);
    for (const name of account ? [account] : Object.keys(locks)) clearRetry(name);
    const affected = siteIds.filter((site) => (!account || accountFor(site) === account) && isEnabled(site));
    return Promise.all(affected.map((site) => ensure(site)));
  }

  function armKeepAlive(armedIn) {
    keepAliveTimer = setTimer(() => {
      if (armedIn !== generation) return;
      keepAlive().catch((error) => log(`Session check failed: ${error.message}`, 'error')).finally(() => { if (armedIn === generation) armKeepAlive(armedIn); });
    }, KEEP_ALIVE_MS);
  }

  function start() {
    if (started) return keepAliveRun || Promise.resolve();
    started = true;
    stopped = false;
    generation += 1;
    armKeepAlive(generation);
    // A back-off saved before a restart, or left by stop(), gets its timer back.
    for (const [account, entry] of Object.entries(retries)) { if (!entry.timer) armRetry(account, entry.failures, entry.at); }
    return keepAlive();
  }

  // Final until the next start(): nothing armed before it re-arms, retries or opens a window afterwards.
  // A run whose password went in without MFA yet is blocked now, not left to resubmit at the next launch;
  // the returned promise is that block's write.
  function stop() {
    started = false;
    stopped = true;
    const interrupted = [...active].filter(([site, run]) => signIn.submitted[site] && !run.sawMfa).map(([site]) => site);
    const writes = interrupted.map((site) => { const write = signIn.blockUnfinished(site); markBlocked(site); return write; });
    generation += 1;
    if (keepAliveTimer) clearTimer(keepAliveTimer);
    keepAliveTimer = null;
    // The timers go, the back-off stays: quitting must not cut a wait short.
    for (const entry of Object.values(retries)) clearTimer(entry.timer);
    retries = Object.fromEntries(Object.entries(retries).map(([account, entry]) => [account, { ...entry, timer: null }]));
    for (const [site, entry] of windows) {
      windows.delete(site);
      try { if (!entry.handle.isDestroyed()) entry.handle.destroy(); } catch { /* already gone */ }
    }
    return Promise.all(writes).then(() => undefined);
  }

  return {
    status,
    ensure,
    keepAlive,
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    fetch: fetchThrough,
    showSignInWindow,
    closeSignInWindow,
    connect,
    connectWithCredentials,
    signInNow,
    signInForPeer,
    unblock,
    start,
    stop,
  };
}

module.exports = {
  createSessionManager, SessionExpired, retryOnExpiry, signInProblem, nextDaytime, isDaytime,
  KEEP_ALIVE_MS, FIRST_RETRY_MS, LATER_RETRY_MS, SETTLE_MS,
};
