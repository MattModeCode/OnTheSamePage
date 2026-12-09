'use strict';

// Decides the next sign-in step from a snapshot of the current page.
// Pure, so every branch is unit-tested without a browser.
//
// Observed flows (signed out, 2026-10-27):
//   Avenue:  avenue.cllmcmaster.ca/d2l/login -> avenue.mcmaster.ca/login.php -> Microsoft SAML
//   Echo360: login.echo360.ca/login (email box) -> McMaster Microsoft sign-in
//   Child's Math: main_intro.php -> /?disconnect=1; main_login.php has a "MacID Login" link to Microsoft
//   LON-CAPA: its own form (username, password, domain); a signed-out /adm/* page serves that form at its own URL,
//   so LON-CAPA's state comes from the page, never the URL alone.

const MICROSOFT_HOST = 'login.microsoftonline.com';
const ECHO_LOGIN_HOST = 'login.echo360.ca';
const { LONCAPA_HOST } = require('../sites.cjs');
const ENTRY = Object.freeze({
  avenue: 'https://avenue.mcmaster.ca/login.php?target=%2Fd2l%2Fhome',
  childsmath: 'https://www.childsmath.ca/childsa/forms/main_login.php',
  loncapa: `https://${LONCAPA_HOST}/adm/roles`,
});

function parse(url) {
  try { return new URL(url); } catch { return null; }
}

// True once the browser is on the real site with a session.
function isSignedIn(site, url) {
  const parsed = parse(url);
  if (!parsed || parsed.protocol !== 'https:') return false;
  const { hostname, pathname } = parsed;
  if (site === 'avenue') return hostname === 'avenue.cllmcmaster.ca' && pathname.startsWith('/d2l/') && !pathname.startsWith('/d2l/login');
  if (site === 'echo') return hostname === 'echo360.ca';
  if (site === 'childsmath') return /(^|\.)childsmath\.ca$/.test(hostname) && pathname.startsWith('/childsa/') && !pathname.endsWith('/main_login.php');
  return false;
}

// After the password goes in, Microsoft leaves its password page within a few seconds, for MFA or the site.
// The page still showing well after that means the password was refused, whatever the markup says, so an
// unrecognised error never turns into a second submission.
const MICROSOFT_REJECT_MS = 15 * 1000;
// The way out of a block the app inferred, rather than read from the site: the password may be fine.
const PAUSED = 'Automatic sign-in is paused. Choose Update password to resume.';
const MICROSOFT_REJECTED = `Microsoft did not accept the password, or the page changed. ${PAUSED}`;
const LONCAPA_REJECTED = `LON-CAPA did not accept the username or password, or the page changed. ${PAUSED}`;

function microsoftStep(page, { email, password, passwordTried, triedFor = 0 }) {
  if (page.error) return { type: 'error', message: page.error };
  if (page.mfaNumber) return { type: 'mfa', number: page.mfaNumber };
  // Ahead of the MFA text check: a changed page with "Verify your identity" beside the password box is not MFA.
  if (page.msPassword && passwordTried && triedFor > MICROSOFT_REJECT_MS) return { type: 'error', message: MICROSOFT_REJECTED, unclear: true };
  if (page.mfaPrompt) return { type: 'mfa', number: '' };
  if (page.kmsi) return { type: 'click', selector: '#idSIButton9', label: 'stay-signed-in' };
  if (page.picker) return { type: 'pick-account', email };
  if (page.msPassword) {
    if (!password) return { type: 'error', missingPassword: true, message: 'No saved password. Enter it in Settings, or sign in here by hand.' };
    // One submission per attempt: a wrong password must never be retried automatically.
    if (passwordTried) return { type: 'wait' };
    return { type: 'fill', field: 'password', selector: 'input[name="passwd"]', submit: '#idSIButton9' };
  }
  if (page.msEmail) return { type: 'fill', field: 'email', selector: 'input[name="loginfmt"]', value: email, submit: '#idSIButton9', host: MICROSOFT_HOST };
  return { type: 'wait' };
}

function microsoftChallenge(page, credentials) {
  if (credentials.passwordTried && page.passwordError) {
    return { type: 'error', field: 'password', message: page.passwordError };
  }
  if (page.msPassword) {
    if (credentials.passwordTried && (page.error || credentials.triedFor > MICROSOFT_REJECT_MS)) {
      return { type: 'error', field: 'password', message: page.error || 'That password was not accepted. Try again.' };
    }
    if (credentials.passwordTried) return { type: 'wait' };
    return { type: 'prompt', field: 'password', selector: 'input[name="passwd"]', submit: '#idSIButton9' };
  }
  if (page.kmsi) return { type: 'prompt', field: 'stay' };
  if (page.options?.length) return { type: 'prompt', field: 'options' };
  if (page.codeKind) return { type: 'prompt', field: 'code' };
  if (page.approve || page.mfaNumber) return { type: 'prompt', field: 'approve' };
  if (page.msEmail && (!credentials.passwordTried || !page.error)) return { ...microsoftStep({ msEmail: true }, credentials), type: 'prompt' };
  if (page.error) return { type: 'error', field: credentials.passwordTried ? 'password' : '', message: page.error };
  if (page.picker) return credentials.email
    ? { type: 'pick-account', email: credentials.email, allowOther: true, host: MICROSOFT_HOST }
    : { type: 'click', selector: '#otherTile', host: MICROSOFT_HOST };
  return { type: 'wait' };
}

function nextStep(site, page, credentials) {
  const parsed = parse(page.url);
  if (!parsed) return { type: 'wait' };
  if (isSignedIn(site, page.url)) return { type: 'done' };
  if (credentials.interactive && parsed.protocol !== 'https:') return { type: 'wait' };
  if (parsed.hostname === MICROSOFT_HOST) return credentials.interactive ? microsoftChallenge(page, credentials) : microsoftStep(page, credentials);
  if (site === 'avenue' && /^avenue\.(cll)?mcmaster\.ca$/.test(parsed.hostname)) return { type: 'navigate', url: ENTRY.avenue };
  if (site === 'echo' && parsed.hostname === ECHO_LOGIN_HOST && page.echoEmail) {
    return { type: credentials.interactive ? 'prompt' : 'fill', field: 'email', selector: '#email', value: credentials.email, submit: '#submitBtn', host: ECHO_LOGIN_HOST };
  }
  if (site === 'childsmath' && /(^|\.)childsmath\.ca$/.test(parsed.hostname)) {
    if (page.cmMacIdLink) return { type: 'click', selector: 'a[href*="login.microsoftonline.com"]', label: 'macid-login' };
    return { type: 'navigate', url: ENTRY.childsmath };
  }
  if (site === 'loncapa') return loncapaStep(parsed, page, credentials);
  return { type: 'wait' };
}

// After the password goes in, LON-CAPA leaves for /adm/roles within a second or two. Its login form still
// showing well after that means the password was refused, whatever words the page uses to say so.
const LONCAPA_REJECT_MS = 15 * 1000;

function loncapaStep(parsed, page, { interactive, password, passwordTried, triedFor = 0 }) {
  if (parsed.protocol !== 'https:' || parsed.hostname !== LONCAPA_HOST) return { type: 'navigate', url: ENTRY.loncapa };
  if (interactive && page.lcLogin && !passwordTried) return { type: 'prompt', field: 'loncapa' };
  if (page.lcError) return { type: 'error', ...(interactive && { field: 'loncapa' }), message: page.lcError };
  if (!page.lcLogin) return page.ready ? { type: 'done' } : { type: 'wait' };
  if (passwordTried) return triedFor > LONCAPA_REJECT_MS ? { type: 'error', message: LONCAPA_REJECTED, unclear: true, ...(interactive && { field: 'loncapa' }) } : { type: 'wait' };
  if (!password) return { type: 'error', missingPassword: true, message: 'No saved LON-CAPA password. Enter it in Settings.' };
  return { type: 'fill', field: 'loncapa' };
}

module.exports = { nextStep, isSignedIn, MICROSOFT_HOST, ECHO_LOGIN_HOST, MICROSOFT_REJECT_MS, PAUSED, ENTRY };
