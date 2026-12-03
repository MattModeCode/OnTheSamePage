'use strict';

const { nextStep, MICROSOFT_HOST, PAUSED } = require('./flows.cjs');
const { inspectAuthPage, fillAndSubmit, fillLoncapa, clickSelector, pickAccount } = require('./page-scripts.cjs');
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
const ACCOUNT_TEXT = Object.freeze({
  mcmaster: {
    setup: 'Add your MacID in Settings.', said: 'Microsoft sign-in said', title: 'McMaster sign-in stopped',
    unfinished: `McMaster sign-in did not finish after the password went in. ${PAUSED}`,
  },
  loncapa: {
    setup: 'Add your LON-CAPA username in Settings.', said: 'LON-CAPA sign-in said', title: 'LON-CAPA sign-in stopped',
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
    const idle = (name) => ![...this.running.keys()].some((site) => accountFor(site) === name);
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
  ensure(site, { ssoOnly = false } = {}) {
    if (!this.running.has(site)) {
      const run = this.loop(site, ssoOnly).finally(() => this.running.delete(site));
      this.running.set(site, run);
    }
    return this.running.get(site);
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

  async loop(site, ssoOnly = false) {
    const account = accountFor(site);
    const text = ACCOUNT_TEXT[account];
    // Whether this run handed the password to the site, read by the session manager when the run ends.
    this.submitted = { ...this.submitted, [site]: false };
    if (this.blocked[account]) { this.setStatus(site, 'error', this.blocked[account]); return false; }
    const credentials = await this.getCredentials(site);
    if (!credentials.email) { this.setStatus(site, 'needs-setup', text.setup); return false; }
    const started = this.now();
    const last = { key: '', at: 0 };
    let passwordTried = false;
    let triedAt = 0;
    let mfaNotified = false;
    let checkedAt = 0;
    let where = 'no page';
    let lastStep = 'none';
    this.setStatus(site, 'signing-in');
    while (this.now() - started < TIMEOUT_MS) {
      let page;
      try { page = await this.execute(site, inspectAuthPage); } catch { await this.sleep(POLL_MS); continue; }
      const step = nextStep(site, page || {}, { ...credentials, passwordTried, triedFor: passwordTried ? this.now() - triedAt : 0 });
      where = whereText(page?.url); lastStep = step.type;
      if (step.type !== 'done' && ['wait', 'navigate'].includes(step.type) && !onHost(page?.url, MICROSOFT_HOST)
        && this.now() - checkedAt >= SERVER_CHECK_MS) {
        checkedAt = this.now();
        if (await this.serverSaysSignedIn(site)) { await this.clearPending(account); this.setStatus(site, 'signed-in'); return true; }
      }
      if (step.type === 'done') { await this.clearPending(account); this.setStatus(site, 'signed-in'); return true; }
      if (ssoOnly && (isSecret(step) || step.type === 'error')) {
        this.setStatus(site, 'error', 'Microsoft asked to sign in again.');
        return false;
      }
      if (step.type === 'error') return this.blockAndReport(site, account, `${text.said}: ${step.message}`, step.unclear ? PAUSED : CHECK_PASSWORD);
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
        if (await this.perform(site, step, page, credentials)) { passwordTried = true; triedAt = this.now(); }
      }
      await this.sleep(POLL_MS);
    }
    // A password went in and neither MFA nor the site followed: whatever happened, it is not tried again.
    if (this.submitted[site] && !mfaNotified) return this.blockUnfinished(site);
    this.setStatus(site, 'error', 'Sign-in did not finish within 3 minutes.');
    this.log(`Sign-in for ${site} timed out on ${where} (last step: ${lastStep}).`, 'error');
    return false;
  }

  serverSaysSignedIn(site) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(false), SERVER_CHECK_TIMEOUT_MS); timer.unref?.(); });
    return Promise.race([Promise.resolve().then(() => this.isSignedIn(site)).catch(() => false), late]).finally(() => clearTimeout(timer));
  }

  waitForApproval(site, number) {
    const detail = number ? `Enter ${number} in Microsoft Authenticator.` : 'Approve the request in Microsoft Authenticator.';
    this.setStatus(site, 'waiting-mfa', detail, { mfaNumber: number || '' });
    this.notify('Approve McMaster sign-in', detail);
  }

  // Runs a step; true when it submitted the password. The marker is saved first, so a run cut short counts
  // as unfinished at the next launch; if it cannot be saved, nothing is typed and the run ends. The password
  // counts as submitted from the moment the fill starts: a fill that throws or times out once the script
  // may have run could have pressed the button. Only a plain false (the script never ran: page loading,
  // run stopped, wrong host, no field) takes that back.
  async perform(site, step, page, credentials) {
    if (!isSecret(step)) { await this.act(site, step, page, credentials); return false; }
    const account = accountFor(site);
    const before = Boolean(this.submitted[site]);
    try { await this.setPending(account, true); }
    catch (error) {
      this.pending = without(this.pending, account);
      throw new Error(`Could not save the sign-in marker, so nothing was typed (${error.message}).`);
    }
    this.submitted = { ...this.submitted, [site]: true };
    const result = await this.act(site, step, page, credentials);
    if (result !== false) return true;
    this.submitted = { ...this.submitted, [site]: before };
    if (!before) await this.clearPending(account);
    return false;
  }

  async act(site, step, page, credentials) {
    if (step.type === 'navigate') return this.navigate(site, step.url);
    if (step.type === 'click') return this.execute(site, clickSelector, step.selector);
    if (step.type === 'pick-account') return this.execute(site, pickAccount, step.email);
    // Anything typed goes only into its own sign-in page. page.url is from the last inspection, so the
    // window checks its live URL again just before running the script, and the script checks once more.
    if (step.field === 'loncapa') {
      if (!onHost(page.url, LONCAPA_HOST)) return false;
      const host = LONCAPA_HOST;
      return this.execute(site, fillLoncapa, { username: credentials.email, password: credentials.password, domain: credentials.domain, host }, { host });
    }
    if (step.field === 'password') {
      if (!onHost(page.url, MICROSOFT_HOST)) return false;
      const host = MICROSOFT_HOST;
      return this.execute(site, fillAndSubmit, { selector: step.selector, value: credentials.password, submit: step.submit, host }, { host });
    }
    const { host } = step;
    if (!host || !onHost(page.url, host)) return false;
    return this.execute(site, fillAndSubmit, { selector: step.selector, value: step.value, submit: step.submit, host }, { host });
  }
}

module.exports = { SignIn, TIMEOUT_MS };
