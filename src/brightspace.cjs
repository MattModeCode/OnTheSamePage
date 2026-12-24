'use strict';

// Turns what a student types or pastes into the host of their school's Brightspace, checked against that server.

const { AVENUE_HOST } = require('./sites.cjs');

const HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])$/;
// McMaster's sign-in address, which students know better than the one Brightspace runs on.
const ALIASES = Object.freeze({ 'avenue.mcmaster.ca': AVENUE_HOST });
const BAD_ADDRESS = 'Enter your school’s Brightspace address, such as learn.school.edu.';

const isBrightspaceHost = (host) => typeof host === 'string' && HOST.test(host);

function httpsHost(url) {
  try { const { protocol, hostname } = new URL(url); return protocol === 'https:' && isBrightspaceHost(hostname) ? hostname : ''; } catch { return ''; }
}

// Every Brightspace site lists its API versions without a sign-in, and nothing else answers this way.
// The host is read after redirects, because some schools keep an old address that forwards to the real one.
async function brightspaceAt(host, fetchFn) {
  const response = await fetchFn(`https://${host}/d2l/api/versions/`);
  if (!response.ok) return '';
  const products = await response.json().catch(() => null);
  return Array.isArray(products) && products.some((product) => product?.ProductCode === 'lp') ? httpsHost(response.url) : '';
}

async function findBrightspaceHost(input, fetchFn) {
  const text = String(input ?? '').trim();
  let typed;
  try { typed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`); } catch { throw new Error(BAD_ADDRESS); }
  const { protocol, hostname, pathname } = typed;
  if (!['https:', 'http:'].includes(protocol) || !isBrightspaceHost(hostname)) throw new Error(BAD_ADDRESS);
  if (Object.hasOwn(ALIASES, hostname)) return ALIASES[hostname];
  try {
    const direct = await brightspaceAt(hostname, fetchFn);
    if (direct) return direct;
    // A school's short address can forward its front page only. The query is left out: it can carry a token.
    const landed = httpsHost((await fetchFn(`https://${hostname}${pathname}`)).url);
    const forwarded = landed && landed !== hostname ? await brightspaceAt(landed, fetchFn) : '';
    if (forwarded) return forwarded;
  } catch {
    throw new Error(`Could not reach ${hostname}. Check the address and your connection.`);
  }
  throw new Error(`${hostname} is not a Brightspace site. Open Brightspace in your browser and copy the address from there.`);
}

module.exports = { findBrightspaceHost, isBrightspaceHost };
