'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { nextStep, MICROSOFT_HOST, PAUSED } = require('./flows.cjs');
const { inspectAuthPage, fillAndSubmit, fillLoncapa, clickSelector, pickAccount, actOnChallenge } = require('./page-scripts.cjs');
const { LONCAPA_HOST } = require('../sites.cjs');

const TIMEOUT_MS = 3 * 60 * 1000;
const POLL_MS = 1200;
// The same click or fill is not repeated while the page is still reacting to it.
const REPEAT_GUARD_MS = 5000;
// How often a run away from Microsoft's credential pages asks the server whether the session already works.
const SERVER_CHECK_MS = 6000;
// A slow answer must not hold the loop while the page moves on to the approval number.
const SERVER_CHECK_TIMEOUT_MS = 8000;
const isSecret = (step) => step.field === 'password' || step.field === 'loncapa';

// Where a run stalled, for the log: host and path only, never a query that could carry a token.
function whereText(url) {
  try { const { hostname, pathname } = new URL(url); return `${hostname}${pathname}`; } catch { return 'no page'; }
}

const onHost = (url, host) => { try { return new URL(url).hostname === host; } catch { return false; } };
// LON-CAPA has its own login; every other site signs in through McMaster's Microsoft account.
const accountFor = (site) => (site === 'loncapa' ? 'loncapa' : 'mcmaster');
const ACCOUNTS = Object.freeze(['mcmaster', 'loncapa']);
const CHECK_PASSWORD = 'Check your password in OnTheSamePage settings.';
const MCMASTER_ADDRESS = /@mcmaster\.ca$/i;
const ACCOUNT_TEXT = Object.freeze({
  mcmaster: {
    setup: 'Add your MacID in Settings.', title: 'McMaster sign-in stopped',
    unfinished: `McMaster sign-in did not finish after the password went in. ${PAUSED}`,
  },
  loncapa: {
    setup: 'Add your LON-CAPA username in Settings.', title: 'LON-CAPA sign-in stopped',
    unfinished: `LON-CAPA sign-in did not finish after the password went in. ${PAUSED}`,
  },
});

// Accounts whose password went in during a run that never finished, as { account: ms }, from a saved copy.
function cleanPending(saved) {
  if (!saved || typeof saved !== 'object') return {};
  return Object.fromEntries(ACCOUNTS.filter((account) => Number.isFinite(saved[account])).map((account) => [account, saved[account]]));
}

const without = (object, key) => { const { [key]: _dropped, ...rest } = object; return rest; };

// Only the two accounts, and only their messages, are taken from a saved copy.
function cleanBlocked(saved) {
  if (!saved || typeof saved !== 'object') return {};
  return Object.fromEntries(ACCOUNTS
    .filter((account) => typeof saved[account] === 'string')
    .map((account) => [account, saved[account].slice(0, 400)]));
}

// The session manager supplies this same credential reader to its runner. Capture the runner so
// interactive windows share the account's submission markers, blocks and automatic runs.
const attached = new WeakMap();
function attachInteractive(readCredentials) {
  const getCredentials = (site) => readCredentials(site);
  const binding = {};
  attached.set(getCredentials, binding);
  return { getCredentials, runner: () => binding.runner };
}

const TIMEOUT = 'Sign-in did not finish within 3 minutes.';
const FAILED = 'The sign-in page did not respond. Try again.';
const size = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const hash = (value) => createHash('sha256').update(value).digest('base64');

function stepAnswer({ step, canSwitch, options }, answer) {
  if (canSwitch && answer.switch === true) return { action: 'switch' };
  if (step === 'email' && typeof answer.value === 'string' && size(answer.value.trim(), 254)) return { value: answer.value.trim() };
  if (step === 'password' && size(answer.value, 1024)) return { value: answer.value, remember: answer.remember === true };
  if (step === 'options') {
    const option = options.find(({ id }) => id === answer.choice);
    if (option) return { action: 'choice', option };
  }
  if (step === 'code' && typeof answer.value === 'string' && /^\d{6}$/.test(answer.value)) {
    return { action: 'code', value: answer.value, checked: answer.trust === true };
  }
  if (step === 'stay' && ['yes', 'no'].includes(answer.value)) return { action: 'stay', value: answer.value, checked: answer.hide === true };
  if (step === 'loncapa' && typeof answer.username === 'string' && size(answer.username.trim(), 254) && size(answer.password, 1024)) {
    return { username: answer.username.trim(), value: answer.password, remember: answer.remember === true };
  }
  return null;
}

// Drives one site's sign-in window through McMaster sign-in. Every browser and
// clock dependency is injected so the loop can be tested with a scripted page.
class SignIn {
  constructor(deps) {
    this.execute = deps.execute; // (site, fn, arg, { host }?) => Promise<result>; with host, runs only on that host
    this.navigate = deps.navigate; // (site, url) => Promise
    // (site) => Promise<boolean>: the server's own answer. A single sign-on can finish on a page whose address
    // the flows do not know; the session working is what counts.
    this.isSignedIn = deps.isSignedIn || (async () => false);
    this.getCredentials = deps.getCredentials; // (site) => Promise<{ email, password, domain? }>
    this.notify = deps.notify || (() => {});
    this.log = deps.log || (() => {});
    this.onStatus = deps.onStatus || (() => {});
    // Told whenever a rejected password blocks or unblocks an account, so the block can outlive a restart.
    // May return a promise for the write.
    this.onBlocked = deps.onBlocked || (() => {});
    // Told, and awaited, before a password goes in and once its outcome is known, so a run cut short by a
    // quit, a crash or a reboot still counts as unfinished at the next launch. Rejects when it cannot save.
    this.onPending = deps.onPending || (() => {});
    this.now = deps.now || Date.now;
    this.sleep = deps.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.running = new Map();
    this.interactive = new Map();
    this.interactiveTail = new Map();
    const binding = attached.get(deps.getCredentials);
    if (binding) binding.runner = this;
    this.status = {};
    this.submitted = {};
    this.blocked = { mcmaster: '', loncapa: '', ...cleanBlocked(deps.blocked) };
    this.pending = cleanPending(deps.pending);
    // A run that was cut short after its password went in blocks its account at once, before anything runs.
    this.recovered = Object.fromEntries(Object.entries(this.pending));
    for (const account of Object.keys(this.recovered)) {
      if (!this.blocked[account]) this.blocked = { ...this.blocked, [account]: ACCOUNT_TEXT[account].unfinished };
    }
  }

  // Saves the blocks taken from an interrupted run, then drops their markers. A marker set again since
  // (a new password was saved and a new run began) is left alone.
  async settleRecovered() {
    const accounts = Object.keys(this.recovered);
    if (!accounts.length) return;
    this.log(`A sign-in was cut short after the password went in (${accounts.join(', ')}). ${PAUSED}`, 'error');
    await this.onBlocked(this.blocked);
    const recovered = this.recovered;
    this.recovered = {};
    const next = Object.fromEntries(Object.entries(this.pending).filter(([account, at]) => recovered[account] !== at));
    if (Object.keys(next).length === Object.keys(this.pending).length) return;
    this.pending = next;
    await this.onPending(this.pending);
  }

  async setPending(account, on) {
    if (Object.hasOwn(this.pending, account) === on) return;
    this.pending = on ? { ...this.pending, [account]: this.now() } : without(this.pending, account);
    await this.onPending(this.pending);
  }

  // Once the outcome is known (MFA, signed in, blocked, nothing typed), the marker goes. A failed write is
  // logged: the marker left behind only blocks the account at the next launch.
  async clearPending(account) {
    try { await this.setPending(account, false); }
    catch (error) { this.log(`Could not clear the sign-in marker: ${error.message}`, 'error'); }
  }

  // `extra` carries details a status needs beyond its message, such as the number to enter for MFA.
  setStatus(site, value, message = '', extra = {}) {
    this.status = { ...this.status, [site]: { value, message, ...extra } };
    this.onStatus(site, this.status[site]);
  }

  // After a rejected password nothing on that account signs in again until the user saves a new one.
  unblock(account) {
    const next = account ? { ...this.blocked, [account]: '' } : { mcmaster: '', loncapa: '' };
    const changed = Object.keys(next).some((key) => next[key] !== this.blocked[key]);
    this.blocked = next;
    if (changed) this.onBlocked(this.blocked);
    // A marker an earlier launch could not clear must not block again after a new password.
    const idle = (name) => !this.interactiveTail.has(name) && ![...this.running.keys()].some((site) => accountFor(site) === name);
    for (const name of account ? [account] : ACCOUNTS) { if (idle(name)) void this.clearPending(name); }
  }

  // Stops automatic sign-in on the account until a new password is saved; the reason outlives a restart.
  // The block is in memory at once; the returned promise is its write.
  block(account, message) {
    if (!ACCOUNTS.includes(account) || !message) return Promise.resolve();
    this.blocked = { ...this.blocked, [account]: String(message).slice(0, 400) };
    return Promise.resolve(this.onBlocked(this.blocked));
  }

  // { ssoOnly }: finish on the existing Microsoft sign-in. A password page or an error ends the run with nothing
  // typed and no block. An approval page still counts: Microsoft has sent the push by the time it shows, so the
  // number is shown rather than left orphaned.
  ensure(site, { ssoOnly = false, credentials } = {}) {
    const interactive = [...this.interactive.values()].find((run) => accountFor(run.site) === accountFor(site));
    if (interactive) {
      if (credentials) {
        if (interactive.terminal) return interactive.run.then(() => this.ensure(site, { credentials }));
        this.setStatus(site, 'error', 'Close the other sign-in before checking your password.');
        return Promise.resolve(false);
      }
      return interactive.site === site ? interactive.run : interactive.run.then((ok) => ok && this.ensure(site, { ssoOnly: true }));
    }
    if (!this.running.has(site)) {
      const run = this.loop(site, ssoOnly, undefined, undefined, credentials).finally(() => this.running.delete(site));
      this.running.set(site, run);
    }
    return this.running.get(site);
  }

  open(site, { onStep, readIdentity, savePassword, saveIdentity, start } = {}) {
    const old = this.interactive.get(site);
    if (old) this.cancel(site, old.attempt);
    const account = accountFor(site);
    const waits = [...this.running].filter(([other]) => accountFor(other) === account).map(([, run]) => run);
    if (this.interactiveTail.has(account)) waits.push(this.interactiveTail.get(account));
    const run = {
      site, attempt: randomUUID(), stepId: 0, onStep, readIdentity, savePassword, saveIdentity, started: this.now(),
      controller: new AbortController(), codeSubmissions: 0, secrets: new Map(),
    };
    this.interactive.set(site, run);
    // A queued run has the same deadline as one that can open its window immediately.
    const timer = setTimeout(() => this.end(run, 'failed', { message: TIMEOUT, recoverable: true }), TIMEOUT_MS);
    timer.unref?.();
    run.run = Promise.allSettled(waits).then(async () => {
      if (run.terminal) return false;
      const driver = start?.(run.controller.signal);
      try {
        const ok = await this.loop(site, false, run, driver);
        if (ok) this.end(run, 'done');
        else if (!run.terminal) this.end(run, 'failed', { message: TIMEOUT, recoverable: true });
        return ok && run.terminal === 'done';
      } finally {
        driver?.close();
      }
    }).catch(async () => {
      if (run.passwordPending) await this.blockUnfinished(site);
      this.end(run, 'failed', { message: FAILED, recoverable: true });
      return false;
    }).finally(() => {
      clearTimeout(timer);
      run.secrets.clear();
      if (this.interactive.get(site) === run) this.interactive.delete(site);
      if (this.interactiveTail.get(account) === run.run) this.interactiveTail.delete(account);
    });
    this.interactiveTail.set(account, run.run);
    return { attempt: run.attempt };
  }

  answer(site, attempt, stepId, answer) {
    const run = this.interactive.get(site);
    if (!run || run.attempt !== attempt || run.terminal || run.current?.stepId !== stepId || run.consumed) return false;
    const accepted = stepAnswer(run.current, answer);
    if (!accepted) return false;
    run.consumed = true;
    run.answer = accepted;
    return true;
  }

  cancel(site, attempt) {
    const run = this.interactive.get(site);
    if (run && run.attempt === attempt && !run.terminal) this.end(run, 'cancelled');
  }

  emit(run, step, details = {}) {
    const packet = { site: run.site, attempt: run.attempt, stepId: ++run.stepId, step, ...details };
    run.current = packet;
    run.consumed = false;
    run.onStep?.(packet);
  }

  end(run, step, details) {
    if (run.terminal) return;
    run.terminal = step;
    run.answer = null;
    run.remember = null;
    run.controller.abort();
    this.emit(run, step, details);
  }

  safeText(run, text, { error = false } = {}) {
    const lookahead = Math.max(0, ...run.secrets.values());
    let result = typeof text === 'string' ? text.trim().slice(0, 300 + lookahead) : '';
    // Retain digests only for redacting a submitted secret if the provider echoes it into visible copy.
    for (const [digest, length] of run.secrets) {
      for (let i = 0; i + length <= result.length; i += 1) {
        if (hash(result.slice(i, i + length)) !== digest) continue;
        result = result.slice(0, i) + '•'.repeat(length) + result.slice(i + length);
        i += length - 1;
      }
    }
    if (error) result = result.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email address]');
    return result.replace(/\s+/g, ' ').slice(0, 300);
  }

  async acceptPassword(run) {
    if (!run.passwordPending) return;
    run.passwordPending = false;
    this.submitted = { ...this.submitted, [run.site]: false };
    const account = accountFor(run.site);
    await this.clearPending(account);
    const { remember: remembered, identity } = run;
    run.remember = null;
    run.identity = null;
    if (run.terminal) return;
    // The site took the password the person typed, so an earlier rejection no longer stands.
    this.unblock(account);
    if (identity && run.saveIdentity) {
      try { await run.saveIdentity(identity); }
      catch { this.log('Could not save the account name from the sign-in.', 'error'); }
    }
    if (remembered && run.savePassword) {
      try { await run.savePassword(account, remembered); }
      catch { this.log('Could not save the accepted password to the Keychain.', 'error'); }
    }
  }

  async prompt(run, step, page, credentials, execute) {
    const { site } = run;
    const field = step.field;
    const error = this.safeText(run, page.error, { error: true });
    const codeFailed = () => {
      const message = error || 'Verification did not finish after three code submissions.';
      this.setStatus(site, 'error', 'Verification did not finish.');
      this.end(run, 'failed', {
        message, error: message, title: this.safeText(run, page.title), field: 'code',
        kind: page.codeKind, recoverable: true,
      });
      return false;
    };
    const submission = run.lastAnswer;
    const changed = submission && (submission.field !== field
      || (submission.action !== 'code' && submission.url !== page.url));
    if (changed) run.lastAnswer = null;
    if (submission && !changed) {
      if (!error) submission.sawClear = true;
      const rejected = error && (submission.sawClear || error !== submission.error || submission.url !== page.url || this.now() - submission.at >= REPEAT_GUARD_MS);
      if (!rejected) return false;
      if (submission.action === 'code' && run.codeSubmissions >= 3) return codeFailed();
      run.lastAnswer = null;
      run.current = null;
    }
    const details = {
      title: this.safeText(run, page.title), body: this.safeText(run, page.body), error,
      ...(field === 'password' && { email: this.safeText(run, page.identity || credentials.email) }),
      ...(field === 'loncapa' && { username: this.safeText(run, credentials.email) }),
      ...(field === 'approve' && { number: this.safeText(run, page.mfaNumber) }),
      ...(['approve', 'code'].includes(field) && { canSwitch: Boolean(page.switchMethod) }),
      ...(field === 'options' && { options: page.options.map(({ id, label, hint }) =>
        ({ id, label: this.safeText(run, label), hint: this.safeText(run, hint) })) }),
      ...(field === 'code' && { kind: page.codeKind, hint: this.safeText(run, page.hint) }),
    };
    const key = JSON.stringify([field, page.url, details]);
    if (!run.current || key !== run.key) {
      run.key = key;
      run.answer = null;
      this.emit(run, field, details);
    }
    const answer = run.answer;
    run.answer = null;
    if (!answer || run.terminal) return false;
    run.lastAnswer = { field, url: page.url, action: answer.action, error, at: this.now(), sawClear: !error };
    if (isSecret(step) || answer.action === 'code') run.secrets.set(hash(answer.value), answer.value.length);
    if (answer.action) {
      if (answer.action === 'code' && run.codeSubmissions >= 3) return codeFailed();
      // The public packet contains redacted text. Compare the option against the original live label.
      if (answer.option) answer.option = page.options.find(({ id }) => id === answer.option.id);
      const host = MICROSOFT_HOST;
      let ran;
      try { ran = await execute(site, actOnChallenge, { ...answer, host }, { host }); }
      catch (error) {
        if (answer.action === 'switch') throw error;
        // The page can move on mid-click (the code went through). Counted as submitted; the next poll decides.
        this.log('The sign-in page changed while an answer went in.', 'info');
      }
      if (ran === false && !run.terminal) {
        run.lastAnswer = null;
        run.current = null;
      } else if (answer.action === 'code') {
        run.codeSubmissions += 1;
      }
      return false;
    }
    if (isSecret(step)) {
      run.passwordPending = true;
      if (answer.remember) run.remember = answer.value;
      if (answer.username) {
        credentials.email = answer.username;
        run.identity = { loncapaUser: answer.username };
      }
      const tried = await this.perform(site, { ...step, type: 'fill' }, page, {
        ...credentials, email: answer.username || credentials.email, password: answer.value,
      }, execute, null, { interactive: run });
      if (!tried) {
        run.passwordPending = false;
        run.remember = null;
        if (!run.terminal) this.end(run, 'failed', { message: FAILED, recoverable: true });
      }
      return tried;
    }
    credentials.email = answer.value;
    // Only a McMaster address names a MacID; a phone number or another address is not saved.
    run.identity = MCMASTER_ADDRESS.test(answer.value) ? { macId: answer.value.replace(MCMASTER_ADDRESS, '') } : null;
    const ran = await this.act(site, { ...step, type: 'fill', value: answer.value }, page, credentials, execute);
    if (ran === false && !run.terminal) {
      run.lastAnswer = null;
      run.current = null;
    }
    return false;
  }

  // One block, one notification: a second report for an account already blocked (the session manager's
  // run timeout, then this loop's own) only updates the status.
  async blockAndReport(site, account, message, advice = CHECK_PASSWORD) {
    if (!this.blocked[account]) {
      const written = this.block(account, message);
      this.log(message, 'error');
      this.notify(ACCOUNT_TEXT[account].title, advice);
      await written;
    }
    this.setStatus(site, 'error', this.blocked[account]);
    await this.clearPending(account);
    return false;
  }

  // A password went in and the run ended without MFA or the site: treated as a rejection, never retried.
  blockUnfinished(site) {
    const account = accountFor(site);
    return this.blockAndReport(site, account, ACCOUNT_TEXT[account].unfinished, PAUSED);
  }

  async loop(site, ssoOnly = false, interactive, driver, candidate) {
    const execute = driver?.execute || this.execute;
    const navigate = driver?.navigate || this.navigate;
    const account = accountFor(site);
    const text = ACCOUNT_TEXT[account];
    // Whether this run handed the password to the site, read by the session manager when the run ends.
    this.submitted = { ...this.submitted, [site]: false };
    if (!interactive && !candidate && this.blocked[account]) { this.setStatus(site, 'error', this.blocked[account]); return false; }
    const credentials = interactive
      ? { ...await interactive.readIdentity?.(site), interactive: true }
      : candidate || await this.getCredentials(site);
    if (!interactive && !credentials.email) { this.setStatus(site, 'needs-setup', text.setup); return false; }
    const started = interactive?.started ?? this.now();
    const last = { key: '', at: 0 };
    let passwordTried = false;
    let candidateIdentified = false;
    let triedAt = 0;
    let mfaNotified = false;
    let checkedAt = 0;
    let where = 'no page';
    let lastStep = 'none';
    this.setStatus(site, 'signing-in');
    while (!interactive?.terminal && this.now() - started < TIMEOUT_MS) {
      let page;
      try { page = await execute(site, inspectAuthPage, interactive ? true : undefined); } catch { await this.sleep(POLL_MS); continue; }
      if (interactive?.terminal) break;
      const step = nextStep(site, page || {}, { ...credentials, passwordTried, triedFor: passwordTried ? this.now() - triedAt : 0 });
      where = whereText(page?.url); lastStep = step.type;
      if (step.type !== 'done' && ['wait', 'navigate'].includes(step.type) && !onHost(page?.url, MICROSOFT_HOST)
        && this.now() - checkedAt >= SERVER_CHECK_MS) {
        checkedAt = this.now();
        if (!candidate && await this.serverSaysSignedIn(site)) {
          if (interactive?.terminal) break;
          await this.finishPassword(site, account, interactive);
          return true;
        }
      }
      if (step.type === 'done') {
        if (candidate && !passwordTried) {
          this.setStatus(site, 'error', 'The provider is already signed in. Sign out there before checking a new password.');
          return false;
        }
        if (driver?.verify && !(await this.serverSaysSignedIn(site))) {
          await this.acceptPassword(interactive);
          await this.sleep(POLL_MS);
          continue;
        }
        if (interactive?.terminal) break;
        await this.finishPassword(site, account, interactive);
        return true;
      }
      if (interactive) {
        if (step.type !== 'prompt' && interactive.current) {
          interactive.current = null;
          interactive.answer = null;
        }
        if (step.type === 'error') {
          const error = this.safeText(interactive, step.message, { error: true });
          // A typo here is not a saved password going bad: the attempt just ends, with no lasting block or alert.
          if (passwordTried && interactive.passwordPending) {
            interactive.passwordPending = false;
            interactive.remember = null;
            interactive.identity = null;
            // A session-manager run joined to this one must not read the typo as an unfinished submission.
            this.submitted = { ...this.submitted, [site]: false };
            await this.clearPending(account);
            this.setStatus(site, 'error', step.field === 'loncapa' ? 'LON-CAPA sign-in stopped.' : 'Microsoft did not accept the password.');
          }
          this.end(interactive, 'failed', {
            title: this.safeText(interactive, page.title), message: error, error, field: step.field, recoverable: true,
            ...(step.field === 'password' && { email: this.safeText(interactive, credentials.email || page.identity) }),
            ...(step.field === 'loncapa' && { username: this.safeText(interactive, credentials.email) }),
          });
          return false;
        }
        if (step.type === 'prompt') {
          if (['approve', 'options', 'code', 'stay'].includes(step.field)) {
            await this.acceptPassword(interactive);
            if (!mfaNotified && !interactive.terminal && step.field === 'approve') {
              mfaNotified = true;
              this.waitForApproval(site, this.safeText(interactive, page.mfaNumber), { notify: false });
            }
          }
          if (!interactive.terminal && await this.prompt(interactive, step, page, credentials, execute)) {
            passwordTried = true;
            triedAt = this.now();
          }
        }
      }
      if (ssoOnly && (isSecret(step) || step.type === 'error')) {
        this.setStatus(site, 'error', 'Microsoft asked to sign in again.');
        return false;
      }
      if (step.type === 'error') {
        if (candidate) {
          this.setStatus(site, 'error', 'Those sign-in details were not accepted. Check them and try again.');
          await this.clearPending(account);
          return false;
        }
        // Provider errors may echo credentials or personal data. Persist only app-authored reasons.
        const message = step.unclear || step.missingPassword ? step.message : account === 'loncapa'
          ? 'LON-CAPA did not accept the username or password.'
          : 'Microsoft sign-in did not accept the details. The saved password may be incorrect.';
        return this.blockAndReport(site, account, message, step.unclear ? PAUSED : CHECK_PASSWORD);
      }
      if (step.type === 'mfa' && !mfaNotified) {
        mfaNotified = true;
        // MFA means the password was accepted: a run cut short from here may try it again.
        await this.clearPending(account);
        this.waitForApproval(site, step.number);
      }
      const key = `${step.type}:${step.url || step.selector || step.email || ''}`;
      const fresh = key !== last.key || this.now() - last.at > REPEAT_GUARD_MS;
      if (fresh && ['navigate', 'fill', 'click', 'pick-account'].includes(step.type)) {
        last.key = key; last.at = this.now();
        if (candidate && step.field === 'password') {
          const address = page.identity?.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i)?.[0];
          const identified = address ? address.toLowerCase() === candidate.email.toLowerCase() : candidateIdentified;
          if (!identified) {
            this.setStatus(site, 'error', 'The provider opened a different or unidentified account. Choose your account in the sign-in window and try again.');
            return false;
          }
        }
        if (candidate && (step.type === 'pick-account' || step.field === 'email')) {
          const picking = step.type === 'pick-account';
          const action = picking ? { ...step, exact: true, allowOther: true, host: MICROSOFT_HOST } : step;
          const result = await this.act(site, action, page, credentials, execute).catch(() => false);
          candidateIdentified = result === (picking ? 'matched' : true);
        } else if (await this.perform(site, step, page, credentials, execute, navigate, { interactive, checkingPassword: Boolean(candidate) })) {
          passwordTried = true;
          triedAt = this.now();
        }
      }
      await this.sleep(POLL_MS);
    }
    if (interactive) {
      if (interactive.passwordPending) await this.blockUnfinished(site);
      else this.setStatus(site, 'error', interactive.terminal === 'cancelled' ? 'Sign-in cancelled.' : TIMEOUT);
      return false;
    }
    if (candidate) {
      if (passwordTried) await this.clearPending(account);
      this.setStatus(site, 'error', 'Sign-in did not finish within 3 minutes.');
      return false;
    }
    // A password went in and neither MFA nor the site followed: whatever happened, it is not tried again.
    if (this.submitted[site] && !mfaNotified) return this.blockUnfinished(site);
    this.setStatus(site, 'error', 'Sign-in did not finish within 3 minutes.');
    this.log(`Sign-in for ${site} timed out on ${where} (last step: ${lastStep}).`, 'error');
    return false;
  }

  async finishPassword(site, account, interactive) {
    if (interactive) {
      await this.acceptPassword(interactive);
      // Also when no password was typed (the Microsoft session was still alive): signing in by hand lifts a block.
      this.unblock(account);
    }
    await this.clearPending(account);
    this.setStatus(site, 'signed-in');
  }

  serverSaysSignedIn(site) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(false), SERVER_CHECK_TIMEOUT_MS); timer.unref?.(); });
    return Promise.race([Promise.resolve().then(() => this.isSignedIn(site)).catch(() => false), late]).finally(() => clearTimeout(timer));
  }

  // An interactive run passes { notify: false }: its panel already shows the number.
  waitForApproval(site, number, { notify = true } = {}) {
    const detail = number ? `Enter ${number} in Microsoft Authenticator.` : 'Approve the request in Microsoft Authenticator.';
    this.setStatus(site, 'waiting-mfa', detail, { mfaNumber: number || '' });
    if (notify) this.notify('Approve McMaster sign-in', detail);
  }

  // Runs a step; true when it submitted the password. The marker is saved first, so a run cut short counts
  // as unfinished at the next launch; if it cannot be saved, nothing is typed and the run ends. The password
  // counts as submitted from the moment the fill starts: a fill that throws or times out once the script
  // may have run could have pressed the button. Only a plain false (the script never ran: page loading,
  // run stopped, wrong host, no field) takes that back.
  async perform(site, step, page, credentials, execute, navigate, { interactive, checkingPassword } = {}) {
    if (!isSecret(step)) { await this.act(site, step, page, credentials, execute, navigate); return false; }
    const account = accountFor(site);
    const before = Boolean(this.submitted[site]);
    try { await this.setPending(account, true); }
    catch (error) {
      this.pending = without(this.pending, account);
      throw new Error(`Could not save the sign-in marker, so nothing was typed (${error.message}).`);
    }
    if (interactive?.terminal) { await this.clearPending(account); return false; }
    this.submitted = { ...this.submitted, [site]: true };
    let result;
    try {
      result = await this.act(site, step, page, credentials, execute, navigate);
    } catch (error) {
      if (!interactive && !checkingPassword) throw error;
      // A navigation can destroy the script context after the click. Poll the new page without submitting again.
      return true;
    }
    if (result !== false) return true;
    this.submitted = { ...this.submitted, [site]: before };
    if (!before) await this.clearPending(account);
    return false;
  }

  async act(site, step, page, credentials, execute = this.execute, navigate = this.navigate) {
    if (step.type === 'navigate') return navigate(site, step.url);
    if (step.type === 'click') return execute(site, clickSelector, step.host ? { selector: step.selector, host: step.host } : step.selector, step.host ? { host: step.host } : undefined);
    if (step.type === 'pick-account') return execute(site, pickAccount,
      step.allowOther ? { email: step.email, host: step.host, ...(step.exact && { exact: true }) } : step.email,
      step.host ? { host: step.host } : undefined);
    // Anything typed goes only into its own sign-in page. page.url is from the last inspection, so the
    // window checks its live URL again just before running the script, and the script checks once more.
    if (step.field === 'loncapa') {
      if (!onHost(page.url, LONCAPA_HOST)) return false;
      const host = LONCAPA_HOST;
      return execute(site, fillLoncapa, { username: credentials.email, password: credentials.password, domain: credentials.domain, host }, { host });
    }
    if (step.field === 'password') {
      if (!onHost(page.url, MICROSOFT_HOST)) return false;
      const host = MICROSOFT_HOST;
      return execute(site, fillAndSubmit, { selector: step.selector, value: credentials.password, submit: step.submit, host }, { host });
    }
    const { host } = step;
    if (!host || !onHost(page.url, host)) return false;
    return execute(site, fillAndSubmit, { selector: step.selector, value: step.value, submit: step.submit, host }, { host });
  }
}

function signInDriver(handle, signal) {
  const close = () => {
    signal.removeEventListener('abort', close);
    if (!handle.isDestroyed()) handle.destroy();
  };
  signal.addEventListener('abort', close, { once: true });
  async function bounded(action) {
    if (signal.aborted) return false;
    let timer;
    let stop;
    const limit = new Promise((_, reject) => {
      stop = () => reject(new Error('Sign-in stopped.'));
      timer = setTimeout(() => reject(new Error('Sign-in page did not respond.')), 20_000);
      signal.addEventListener('abort', stop, { once: true });
    });
    try { return await Promise.race([action(), limit]); }
    finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  }
  return {
    close,
    verify: true,
    execute: (_site, fn, argument, options) => bounded(() => handle.execute(fn, argument, options)),
    navigate: (_site, url) => bounded(() => handle.navigate(url)),
  };
}

module.exports = { SignIn, TIMEOUT_MS, attachInteractive, signInDriver };
