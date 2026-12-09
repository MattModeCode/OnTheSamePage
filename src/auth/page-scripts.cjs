'use strict';

// Functions serialised into the site's page with executeJavaScript. Each must be
// self-contained: no closures over this module.

function inspectAuthPage(interactive = false) {
  const displayed = (element) => Boolean(element) && element.offsetParent !== null;
  const visible = (element) => displayed(element) && !element.disabled;
  const text = (selector) => document.querySelector(selector)?.textContent.trim() || '';
  const body = document.body?.innerText || '';
  const shownText = (selector) => [...document.querySelectorAll(selector)].filter(displayed)
    .map((element) => (element.innerText ?? element.textContent).trim()).find(Boolean) || '';
  const passwordError = shownText('#passwordError, [data-testid="passwordError"]');
  const errorText = passwordError || shownText('#usernameError, #idTD_Error, .alert-error');
  const page = {
    url: location.href,
    msEmail: visible(document.querySelector('input[name="loginfmt"]')),
    msPassword: visible(document.querySelector('input[name="passwd"]')),
    kmsi: Boolean(document.querySelector('#KmsiCheckboxField')) || /Stay signed in\?/.test(body),
    picker: Boolean(document.querySelector('#tilesHolder')) && /Pick an account/i.test(body),
    mfaNumber: text('#idRichContext_DisplaySign'),
    mfaPrompt: /Approve sign in request|Enter code|Verify your identity/i.test(body),
    error: errorText.slice(0, 300),
    passwordError: interactive ? passwordError : passwordError.slice(0, 300),
    identity: shownText('#displayName, #userDisplayName'),
    echoEmail: visible(document.querySelector('#email')) && Boolean(document.querySelector('#submitBtn')),
    cmMacIdLink: Boolean(document.querySelector('a[href*="login.microsoftonline.com"]')),
    ready: document.readyState === 'complete',
    lcLogin: Boolean(document.querySelector('form[name="client"] input[type="password"]')),
    lcError: (document.querySelector('form[name="client"]') && /could not be authenticated|incorrect|not a valid/i.test(body))
      ? shownText('.alert-error, [role="alert"]') || 'LON-CAPA rejected the username or password.' : '',
  };
  if (!interactive) return page;

  const plain = (value) => (value || '').replace(/\s+/g, ' ').trim();
  const shown = (selector) => [...document.querySelectorAll(selector)].filter(visible);
  const read = (els) => els.map((el) => (el.innerText ?? el.textContent).trim()).filter(Boolean).join(' ');
  const title = read(shown('#loginHeader, #idDiv_SAOTCS_Proofs_Title, #idDiv_SAOTCC_Title, #idDiv_SAOTCAS_Title, [role="heading"], h1, h2').slice(0, 1));
  const instructions = shown('#loginDescription, #idDiv_SAOTCC_Description, #idDiv_SAOTCAS_Description, #idDiv_SAOTCS_Description, #idDiv_SAOTCC_OTCDescription, #idRichContext_DisplaySign_Info, #idDiv_KMSI_Description, .displaySignInfo, .auth-description, main > p');
  const description = read(instructions);
  const hint = read(shown('#idDiv_SAOTCC_PhoneNumber, .phoneNumber, .sms-hint'));
  const code = shown('#idTxtBx_SAOTCC_OTC, #idTxtBx_SAOTCC_OTCInput, input[autocomplete="one-time-code"]')[0];
  const methods = [...document.querySelectorAll('#idDiv_SAOTCS_Proofs [role="option"], #idDiv_SAOTCS_Proofs [role="button"], #idDiv_SAOTCS_Proofs [data-value], #idDiv_SAOTCS_Proofs button')];
  const options = methods.flatMap((el, index) => {
    if (!visible(el) || methods.some((parent) => parent !== el && parent.contains(el))) return [];
    const label = plain(read([el.querySelector('.tile-text, .option-label') || el]));
    const hint = read([el.querySelector('.tile-description, .option-hint')].filter(Boolean));
    return label ? [{ id: String(index), label, hint }] : [];
  });
  const switchMethod = shown('#signInAnotherWay, #idA_SAOTCAS_TroubleLink, #idA_SAOTCC_TroubleLink').length > 0;
  const errors = shown('#usernameError, #passwordError, #idTD_Error, #idDiv_SAOTCC_OTC_Error, #idSpan_SAOTCC_Error_OTC, #idDiv_SAOTCAS_Error, .alert-error, [role="alert"]');
  const error = page.passwordError || read(errors) || page.lcError;
  return {
    ...page,
    title,
    kmsi: shown('#KmsiCheckboxField').length > 0 || /Stay signed in\?/i.test(title),
    body: description,
    error,
    mfaNumber: shown('#idRichContext_DisplaySign').length && /^\d{1,3}$/.test(page.mfaNumber) ? page.mfaNumber : '',
    approve: /Approve sign.in request|check your Authenticator/i.test(title)
      || shown('#idDiv_SAOTCAS_Title, #idRichContext_DisplaySign').length > 0,
    options,
    switchMethod,
    codeKind: code ? (/\bsms\b|text message|texted|sent (?:a code )?to (?:your )?\+?[^.]*\d/i.test(`${title} ${description}`) || hint ? 'sms' : 'app') : '',
    hint,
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

function clickSelector(argument) {
  const { selector, host } = typeof argument === 'string' ? { selector: argument } : argument;
  if (host && (location.protocol !== 'https:' || location.hostname !== host)) return false;
  const element = document.querySelector(selector);
  if (!element) return false;
  element.click();
  return true;
}

// These controls are re-resolved on the live Microsoft page. No selector crosses IPC.
function actOnChallenge({ action, value, option, checked, host }) {
  if (location.protocol !== 'https:' || location.hostname !== host) return false;
  const visible = (element) => element && element.offsetParent !== null && !element.disabled;
  const find = (selector) => [...document.querySelectorAll(selector)].find(visible);
  if (action === 'choice') {
    const methods = [...document.querySelectorAll('#idDiv_SAOTCS_Proofs [role="option"], #idDiv_SAOTCS_Proofs [role="button"], #idDiv_SAOTCS_Proofs [data-value], #idDiv_SAOTCS_Proofs button')];
    const method = methods[Number(option.id)];
    const label = method?.querySelector('.tile-text, .option-label') || method;
    if (!visible(method) || (label.innerText ?? label.textContent).replace(/\s+/g, ' ').trim() !== option.label) return false;
    method.click();
    return true;
  }
  if (action === 'switch') {
    const link = find('#signInAnotherWay, #idA_SAOTCAS_TroubleLink, #idA_SAOTCC_TroubleLink');
    if (!link) return false;
    link.click();
    return true;
  }
  const checkbox = find(action === 'stay' ? '#KmsiCheckboxField' : '#idChkBx_SAOTCC_KMSI, #idChkBx_SAOTCC_TrustDevice');
  if (action === 'stay') {
    const button = find(value === 'yes' ? '#idSIButton9' : '#idBtn_Back');
    if (!button || (!checkbox && !/Stay signed in\?/i.test(document.body?.innerText || ''))) return false;
    if (checkbox && checkbox.checked !== checked) checkbox.click();
    button.click();
    return true;
  }
  if (action !== 'code') return false;
  const input = find('#idTxtBx_SAOTCC_OTC, #idTxtBx_SAOTCC_OTCInput, input[autocomplete="one-time-code"]');
  const selector = '#idSubmit_SAOTCC_Continue, #idSIButton9';
  if (!input || ![...document.querySelectorAll(selector)].some((button) => button.offsetParent !== null)) return false;
  if (checkbox && checkbox.checked !== checked) checkbox.click();
  input.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return new Promise((resolve) => setTimeout(() => {
    const button = find(selector);
    if (!button || !visible(input)) { resolve(true); return; }
    button.click();
    resolve(true);
  }, 150));
}

function pickAccount(argument) {
  const { email, host, exact } = typeof argument === 'string' ? { email: argument } : argument;
  if (host && (location.protocol !== 'https:' || location.hostname !== host)) return false;
  const tiles = [...document.querySelectorAll('#tilesHolder [role="button"], #tilesHolder .table')];
  if (exact) {
    const match = tiles.find((tile) => {
      const addresses = (tile.textContent.toLowerCase().match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/g) || []);
      return addresses.length === 1 && addresses[0] === email.toLowerCase();
    });
    if (match) { match.click(); return 'matched'; }
    document.querySelector('#otherTile')?.click();
    return false;
  }
  const match = tiles.find((tile) => tile.textContent.toLowerCase().includes(email.toLowerCase()))
    || (host && document.querySelector('#otherTile'));
  if (!match) return false;
  match.click();
  return true;
}

module.exports = { inspectAuthPage, fillAndSubmit, fillLoncapa, clickSelector, pickAccount, actOnChallenge };
