'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { classify, probeUrl, isLoginUrl, looksLikeLoginPage, looksLikeSignInContent } = require('../src/session/probe.cjs');
const { enrollmentsUrl } = require('../src/sync/echo/core.cjs');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'session', name), 'utf8');
const answer = (url, extra = {}) => ({ ok: true, status: 200, url, contentType: 'text/html; charset=utf-8', body: '', ...extra });
const SITES = ['avenue', 'echo', 'childsmath', 'loncapa'];

test('each site has a probe URL, and Echo360 uses the route its sync reads first', () => {
  assert.equal(probeUrl('avenue'), 'https://avenue.cllmcmaster.ca/d2l/api/lp/1.63/users/whoami');
  assert.equal(probeUrl('echo'), enrollmentsUrl('https://echo360.ca'));
  assert.equal(probeUrl('childsmath'), 'https://www.childsmath.ca/childsa/forms/main_intro.php');
  assert.equal(probeUrl('loncapa'), 'https://loncapa.physics.mcmaster.ca/adm/roles');
  assert.throws(() => probeUrl('nowhere'), /No session check/);
});

test('a network error or a 5xx is unknown for every site, never signed out', () => {
  for (const site of SITES) {
    assert.equal(classify(site, { error: 'ENOTFOUND' }), 'unknown', site);
    assert.equal(classify(site, answer(probeUrl(site), { ok: false, status: 503, body: fixture('loncapa-signed-out.html') })), 'unknown', site);
    assert.equal(classify(site, answer(probeUrl(site), { ok: false, status: 500 })), 'unknown', site);
    assert.equal(classify(site, null), 'unknown', site);
  }
  assert.equal(classify('nowhere', answer('https://example.com/')), 'unknown');
});

test('Brightspace: whoami JSON is signed in; refusals, sign-in hops and sign-in forms are signed out', () => {
  const url = probeUrl('avenue');
  const json = { contentType: 'application/json; charset=utf-8', body: '{"Identifier":"123","FirstName":"A","UniqueName":"student"}' };
  assert.equal(classify('avenue', answer(url, json)), 'signed-in');
  assert.equal(classify('avenue', answer(url, { ...json, body: '{"UniqueName":"student"}' })), 'signed-in');
  assert.equal(classify('avenue', answer(url, { ok: false, status: 401 })), 'signed-out');
  assert.equal(classify('avenue', answer(url, { ok: false, status: 403 })), 'signed-out');
  assert.equal(classify('avenue', answer('https://avenue.cllmcmaster.ca/d2l/login?sessionExpired=1')), 'signed-out');
  assert.equal(classify('avenue', answer('https://login.microsoftonline.com/tenant/saml2')), 'signed-out');
  assert.equal(classify('avenue', answer(url, { body: '<html><form><input type="password"></form></html>' })), 'signed-out', 'a password form at the API is a login page');
  assert.equal(classify('avenue', answer(url, { body: '<html><input name="loginfmt"></html>' })), 'signed-out');
  assert.equal(classify('avenue', answer(url, { body: '<html><p>Maintenance</p></html>' })), 'unknown', 'other HTML is not evidence');
  assert.equal(classify('avenue', answer('https://avenue.cllmcmaster.ca/d2l/home', { contentType: 'application/json', body: '{}' })), 'unknown', 'an unexpected final URL is not evidence');
  assert.equal(classify('avenue', answer('https://status.example/outage')), 'unknown');
  assert.equal(classify('avenue', answer('https://elsewhere.example/d2l/api/x', { contentType: 'application/json', body: '{"Identifier":"1"}' })), 'unknown', 'whoami only counts from Brightspace');
  assert.equal(classify('avenue', answer(url, { contentType: 'application/json', body: '{"Something":"else"}' })), 'unknown');
  assert.equal(classify('avenue', answer(url, { ok: false, status: 429, contentType: 'application/json' })), 'unknown');
});

test('Echo360: JSON is signed in; a login redirect, a login form or a refusal is signed out', () => {
  const url = probeUrl('echo');
  assert.equal(classify('echo', answer(url, { contentType: 'application/json', body: '{"data":[' })), 'signed-in', 'judged by type, so a truncated body is fine');
  assert.equal(classify('echo', answer('https://login.echo360.ca/login?redirectUrl=x', { body: fixture('echo-login.html') })), 'signed-out');
  assert.equal(classify('echo', answer(url, { body: fixture('echo-login.html') })), 'signed-out', 'a login form served at the API URL');
  assert.equal(classify('echo', answer(url, { ok: false, status: 401, contentType: 'application/json' })), 'signed-out');
  assert.equal(classify('echo', answer(url, { ok: false, status: 403 })), 'signed-out');
  assert.equal(classify('echo', answer(url, { contentType: '', body: '{"data":[' })), 'signed-in', 'no content type, but JSON');
  assert.equal(classify('echo', answer(url, { contentType: 'text/plain', body: '\uFEFF [{"x":1}]' })), 'signed-in', 'text/plain JSON');
  assert.equal(classify('echo', answer(url, { contentType: 'text/plain', body: 'Service paused' })), 'unknown');
  assert.equal(classify('echo', answer(url, { body: '{"looks":"like json but is served as HTML"}' })), 'unknown');
  assert.equal(classify('echo', answer(url, { body: '<html><p>Maintenance</p></html>' })), 'unknown');
  assert.equal(classify('echo', answer(url, { ok: false, status: 404, contentType: 'application/json' })), 'unknown');
});

test("Child's Math: signed in only on /childsa/ pages with the Log Out link; signed out only on clear evidence", () => {
  const url = probeUrl('childsmath');
  assert.equal(classify('childsmath', answer(url, { body: fixture('childsmath-signed-in.html') })), 'signed-in');
  assert.equal(classify('childsmath', answer('https://www.childsmath.ca/?disconnect=1', { body: fixture('childsmath-signed-in.html') })), 'signed-out', 'the disconnect bounce');
  assert.equal(classify('childsmath', answer('https://www.childsmath.ca/childsa/forms/main_login.php', { body: fixture('childsmath-signed-out.html') })), 'signed-out');
  assert.equal(classify('childsmath', answer(url, { body: '<html><p>No account menu</p></html>' })), 'unknown', 'a page without the logout link is not evidence');
  assert.equal(classify('childsmath', answer(url, { status: 302, body: '' })), 'unknown', 'a bare 3xx is not evidence');
  const bounce = '<html><a href="https://www.childsmath.ca/childsa/forms/main_login.php">login</a></html>';
  assert.equal(classify('childsmath', answer('', { body: bounce })), 'signed-out', 'the disconnect page with no final address (Electron fetch)');
  assert.equal(looksLikeSignInContent('childsmath', bounce), true);
  assert.equal(looksLikeSignInContent('childsmath', fixture('childsmath-signed-in.html')), false);
  assert.equal(classify('childsmath', answer(url, { ok: false, status: 404 })), 'unknown', 'a 404 is not evidence');
  assert.equal(classify('childsmath', answer(url, { ok: false, status: 403 })), 'signed-out', 'a refusal is');
  assert.equal(classify('childsmath', answer(url, { body: '<form><input type="password"></form>' })), 'signed-out', 'a login form is');
  assert.equal(classify('childsmath', answer('https://elsewhere.example/childsa/x', { body: 'main_logout.php' })), 'unknown');
});

test('LON-CAPA: the logout link means signed in, the client login form means signed out', () => {
  const url = probeUrl('loncapa');
  assert.equal(classify('loncapa', answer(url, { body: fixture('loncapa-signed-in.html') })), 'signed-in');
  assert.equal(classify('loncapa', answer(url, { body: fixture('loncapa-signed-out.html') })), 'signed-out');
  const both = `${fixture('loncapa-signed-in.html')}${fixture('loncapa-signed-out.html')}`;
  assert.equal(classify('loncapa', answer(url, { body: both })), 'signed-out', 'the login form wins over a stray logout link');
  assert.equal(classify('loncapa', answer(url, { body: '<html><p>Busy</p></html>' })), 'unknown');
  assert.equal(classify('loncapa', answer(url, { ok: false, status: 404, body: '/adm/logout' })), 'unknown');
});

test('sign-in hops and login pages are recognised, and ordinary pages are not', () => {
  for (const url of [
    'https://login.microsoftonline.com/x', 'https://login.echo360.ca/login', 'https://avenue.mcmaster.ca/login.php?target=x',
    'https://avenue.cllmcmaster.ca/d2l/login', 'https://www.childsmath.ca/?disconnect=1', 'https://www.childsmath.ca/childsa/forms/main_login.php',
  ]) assert.equal(isLoginUrl(url), true, url);
  for (const url of ['https://avenue.cllmcmaster.ca/d2l/api/le/1.99/1/content/topics/2/file', 'https://echo360.ca/section/x/syllabus', 'https://www.childsmath.ca/', 'not a url']) {
    assert.equal(isLoginUrl(url), false, url);
  }
  assert.equal(looksLikeLoginPage('avenue', '<input name="loginfmt">'), true);
  assert.equal(looksLikeLoginPage('avenue', '<html><h1>Week 3 notes</h1></html>'), false);
  assert.equal(looksLikeLoginPage('echo', fixture('echo-login.html')), true);
  assert.equal(looksLikeLoginPage('loncapa', fixture('loncapa-signed-out.html')), true);
  assert.equal(looksLikeLoginPage('loncapa', fixture('loncapa-signed-in.html')), false);
});

test('content fetches use only site sign-in markers, never a generic password form', () => {
  const quiz = '<html><h1>Quiz 3</h1><form><input type="password" name="quizpw"></form></html>';
  assert.equal(looksLikeLoginPage('avenue', quiz), true, 'the probe stays strict');
  assert.equal(looksLikeSignInContent('avenue', quiz), false, 'an instructor page with a password box is content');
  assert.equal(looksLikeSignInContent('avenue', '<input name="loginfmt">'), true, 'the Microsoft sign-in page is not');
  assert.equal(looksLikeSignInContent('echo', fixture('echo-login.html')), true);
  assert.equal(looksLikeSignInContent('echo', quiz), false);
  assert.equal(looksLikeSignInContent('loncapa', fixture('loncapa-signed-out.html')), true);
});
