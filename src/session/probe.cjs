'use strict';

// Decides from one plain request whether a site's server-side session is alive. Pure, so every branch
// is unit-tested. A tab's URL is not evidence: a page keeps showing signed-in content long after the
// session behind it has expired, which is why this asks the server instead.
//
// The rule throughout: only clear evidence counts. 'signed-in' needs the site's own signed-in answer;
// 'signed-out' needs a 401/403, a sign-in hop (isLoginUrl) or a sign-in form (looksLikeLoginPage).
// A network error, a 5xx or anything unrecognised is 'unknown', so an outage or a changed page cannot
// start a loop of sign-ins.

const { enrollmentsUrl } = require('../sync/echo/core.cjs');
const { MICROSOFT_HOST } = require('../auth/flows.cjs');
const { LONCAPA_HOST, SITES } = require('../sites.cjs');

const ECHO_ORIGIN = 'https://echo360.ca';
const CHILDSMATH_HOST = /(^|\.)childsmath\.ca$/;

const PROBE_URLS = Object.freeze({
  // The smallest call that needs a session; the crawler uses the same LP API version.
  get avenue() { return new URL('/d2l/api/lp/1.63/users/whoami', SITES.avenue.home).href; },
  // The route the Echo360 sync reads first, so a pass here means the sync's first call passes too.
  echo: enrollmentsUrl(ECHO_ORIGIN),
  childsmath: 'https://www.childsmath.ca/childsa/forms/main_intro.php',
  loncapa: `https://${LONCAPA_HOST}/adm/roles`,
});

// LON-CAPA writes some attributes with single quotes, so both are accepted.
const LONCAPA_LOGIN = /<form\b[^>]*\bname\s*=\s*["']client["'][\s\S]*?<input\b[^>]*\btype\s*=\s*["']password["']/i;
// Generic, so only the probe uses it: course content an instructor wrote may carry a password form too.
const PASSWORD_FORM = /<form\b[\s\S]*?<input\b[^>]*\btype\s*=\s*["']?password\b/i;
const MICROSOFT_EMAIL_BOX = /\bname\s*=\s*["']loginfmt["']/i;
// Echo360's first login step asks only for an email, with no password box yet.
const ECHO_EMAIL_BOX = /\bid\s*=\s*["']email["'][\s\S]*?\bid\s*=\s*["']submitBtn["']/i;

const parse = (url) => { try { return new URL(url); } catch { return null; } };
const isHtml = (contentType) => /text\/html|application\/xhtml/i.test(contentType || '');
const isJson = (contentType) => /[/+]json\b/i.test(contentType || '');
const is2xx = (status) => status >= 200 && status < 300;
// The start of a JSON document, so a truncated body still counts.
const startsLikeJson = (body) => /^\uFEFF?\s*[[{]/.test(body);
const isAuthRefusal = (status) => status === 401 || status === 403;

function probeUrl(site) {
  const url = PROBE_URLS[site];
  if (!url) throw new Error(`No session check for ${site}.`);
  return url;
}

// True when a URL is one of the sign-in hops the sites send a lapsed session to.
function isLoginUrl(url) {
  const parsed = parse(url);
  if (!parsed) return false;
  const { hostname, pathname, search } = parsed;
  if (hostname === MICROSOFT_HOST || hostname === 'login.echo360.ca') return true;
  if (hostname === 'avenue.mcmaster.ca' && pathname.startsWith('/login')) return true;
  if (SITES.avenue.hosts.includes(hostname) && pathname.startsWith('/d2l/login')) return true;
  if (CHILDSMATH_HOST.test(hostname)) return pathname.endsWith('/main_login.php') || (pathname === '/' && /(^|[?&])disconnect=/.test(search));
  return false;
}

// True when an HTML body is a sign-in form rather than content. Strict enough for a probe URL, which
// never serves a form of its own.
// Backs up the address check for the /?disconnect=1 bounce: the page it lands on links to the login form and
// has no account menu; signed-in pages always have one.
const childsMathSignedOut = (text) => text.includes('main_login.php') && !text.includes('main_logout.php');

function looksLikeLoginPage(site, body = '') {
  const text = String(body);
  return looksLikeSignInContent(site, text) || (site !== 'loncapa' && PASSWORD_FORM.test(text));
}

// The narrower check for content fetches: only a site's own sign-in markers, never a generic password
// form, so a course file that happens to contain one is not mistaken for an ended session.
function looksLikeSignInContent(site, body = '') {
  const text = String(body);
  if (site === 'loncapa') return LONCAPA_LOGIN.test(text);
  if (site === 'childsmath' && childsMathSignedOut(text)) return true;
  if (site === 'echo' && ECHO_EMAIL_BOX.test(text)) return true;
  return MICROSOFT_EMAIL_BOX.test(text);
}

const CLASSIFIERS = Object.freeze({
  avenue({ status, url, contentType, body }) {
    if (isAuthRefusal(status) || isLoginUrl(url)) return 'signed-out';
    if (isHtml(contentType)) return looksLikeLoginPage('avenue', body) ? 'signed-out' : 'unknown';
    const parsed = parse(url);
    const onApi = Boolean(parsed) && parsed.hostname === new URL(SITES.avenue.home).hostname && parsed.pathname.startsWith('/d2l/api/');
    if (onApi && is2xx(status) && /"(Identifier|UniqueName)"\s*:/.test(body)) return 'signed-in';
    return 'unknown';
  },
  echo({ status, url, contentType, body }) {
    if (isAuthRefusal(status) || isLoginUrl(url)) return 'signed-out';
    // Judged without parsing, since the body may be truncated: a JSON type, or a non-HTML body that opens like JSON.
    if (is2xx(status) && (isJson(contentType) || (!isHtml(contentType) && startsLikeJson(body)))) return 'signed-in';
    if (isHtml(contentType) && looksLikeLoginPage('echo', body)) return 'signed-out';
    return 'unknown';
  },
  childsmath({ status, url, body }) {
    // A lapsed session bounces to /?disconnect=1 or the login page.
    if (isAuthRefusal(status) || isLoginUrl(url)) return 'signed-out';
    if (status < 200 || status >= 400) return 'unknown';
    const parsed = parse(url);
    const onPages = Boolean(parsed) && CHILDSMATH_HOST.test(parsed.hostname) && parsed.pathname.startsWith('/childsa/');
    // Every signed-in page carries the account menu's Log Out link.
    if (onPages && body.includes('main_logout.php')) return 'signed-in';
    return looksLikeLoginPage('childsmath', body) ? 'signed-out' : 'unknown';
  },
  loncapa({ status, body }) {
    // A signed-out /adm page serves the login form at its own URL, so only the content can tell.
    if (looksLikeLoginPage('loncapa', body)) return 'signed-out';
    if (is2xx(status) && body.includes('/adm/logout')) return 'signed-in';
    return 'unknown';
  },
});

// response: { ok, status, url (final, after redirects), contentType, body } or { error }.
function classify(site, response) {
  const check = CLASSIFIERS[site];
  if (!check || !response || response.error || !Number.isFinite(response.status)) return 'unknown';
  if (response.status >= 500) return 'unknown';
  return check({ ...response, body: String(response.body ?? ''), contentType: response.contentType || '' });
}

module.exports = { classify, probeUrl, isLoginUrl, looksLikeLoginPage, looksLikeSignInContent, isHtml, PROBE_URLS };
