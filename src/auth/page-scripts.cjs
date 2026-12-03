'use strict';

// Functions serialised into the site's page with executeJavaScript. Each must be
// self-contained: no closures over this module.

function inspectAuthPage() {
  const visible = (element) => Boolean(element) && element.offsetParent !== null && !element.disabled;
  const text = (selector) => document.querySelector(selector)?.textContent.trim() || '';
  const body = document.body?.innerText || '';
  const errorText = ['#usernameError', '#passwordError', '#idTD_Error', '.alert-error']
    .map(text).find((value) => value) || '';
  return {
    url: location.href,
    msEmail: visible(document.querySelector('input[name="loginfmt"]')),
    msPassword: visible(document.querySelector('input[name="passwd"]')),
    kmsi: Boolean(document.querySelector('#KmsiCheckboxField')) || /Stay signed in\?/.test(body),
    picker: Boolean(document.querySelector('#tilesHolder')) && /Pick an account/i.test(body),
    mfaNumber: text('#idRichContext_DisplaySign'),
    mfaPrompt: /Approve sign in request|Enter code|Verify your identity/i.test(body),
    error: errorText.slice(0, 300),
    echoEmail: visible(document.querySelector('#email')) && Boolean(document.querySelector('#submitBtn')),
    cmMacIdLink: Boolean(document.querySelector('a[href*="login.microsoftonline.com"]')),
    ready: document.readyState === 'complete',
    lcLogin: Boolean(document.querySelector('form[name="client"] input[type="password"]')),
    lcError: (document.querySelector('form[name="client"]') && /could not be authenticated|incorrect|not a valid/i.test(body))
      ? 'LON-CAPA rejected the username or password.' : '',
  };
}

// With `host`, nothing is filled unless the page is on that host over https.
function fillAndSubmit({ selector, value, submit, host }) {
  if (host && (location.protocol !== 'https:' || location.hostname !== host)) return false;
  const input = document.querySelector(selector);
  if (!input) return false;
  // React-style inputs ignore a plain .value assignment, so use the native setter and fire events.
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  input.focus();
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return new Promise((resolve) => setTimeout(() => {
    const button = document.querySelector(submit);
    if (!button || button.disabled) { resolve(false); return; }
    button.click();
    resolve(true);
  }, 150));
}

// LON-CAPA's login fields start read-only and its submit handler encrypts the password itself,
// so the fields are unlocked, filled, and the form's own submit button is pressed.
function fillLoncapa({ username, password, domain, host }) {
  if (host && (location.protocol !== 'https:' || location.hostname !== host)) return false;
  const form = document.querySelector('form[name="client"]');
  const user = form?.querySelector('input[name="uname"]');
  const secret = form?.querySelector('input[type="password"]');
  const dom = form?.querySelector('input[name="udom"]');
  const button = form?.querySelector('input[type="submit"], button[type="submit"]');
  if (!user || !secret || !dom || !button) return false;
  for (const input of [user, secret, dom]) input.removeAttribute('readonly');
  user.value = username;
  secret.value = password;
  dom.value = domain;
  button.click();
  return true;
}

function clickSelector(selector) {
  const element = document.querySelector(selector);
  if (!element) return false;
  element.click();
  return true;
}

function pickAccount(email) {
  const tiles = [...document.querySelectorAll('#tilesHolder [role="button"], #tilesHolder .table')];
  const match = tiles.find((tile) => tile.textContent.toLowerCase().includes(email.toLowerCase()));
  if (!match) return false;
  match.click();
  return true;
}

module.exports = { inspectAuthPage, fillAndSubmit, fillLoncapa, clickSelector, pickAccount };
