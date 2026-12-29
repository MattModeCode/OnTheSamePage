'use strict';

// The link's moving parts that main.cjs wires up: the GitHub token (saved, read, removed), Check link,
// the state the window sees, this computer's MFA banner and the requests other computers send.
// Nothing here loads Electron, so all of it runs under node --test. The token goes only to the store
// and the remote's Authorization header: never into a log line, an error or the window's payload.

const fs = require('node:fs');
const path = require('node:path');
const { validateSettings } = require('../config.cjs');
const { validateLinkToken } = require('../storage.cjs');
const { CHECK_MESSAGES } = require('./remote-github.cjs');
const { activeBanner, MAX_CLOCK_SKEW_MS } = require('./replicator.cjs');
// A peer's sync-now waits as long between runs of one site as the local API's POST /sync does.
const { SYNC_COOLDOWN_MS } = require('../board/api.cjs');

const MAX_NAME = 80;
const MINUTE_MS = 60 * 1000;

// "Mac clock is off by 7 min", when a peer's clock differs from this one by more than five minutes.
function clockWarning(name, skewMs) {
  if (typeof skewMs !== 'number' || !Number.isFinite(skewMs) || Math.abs(skewMs) <= MAX_CLOCK_SKEW_MS) return '';
  return `${name} clock is off by ${Math.round(Math.abs(skewMs) / MINUTE_MS)} min`;
}

// A setup code carries the repo and the token to another computer. It is encoded, not encrypted: whoever has it has the token.
const SETUP_CODE = /^ots1-([A-Za-z0-9_-]{1,1000})$/;

function readSetupCode(input, settings) {
  try {
    const [, body] = SETUP_CODE.exec(String(input ?? '').trim());
    const [repo, token] = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return { repo: validateSettings({ ...settings, link: { ...settings.link, enabled: true, repo } }).link.repo, token: validateLinkToken(token) };
  } catch {
    // Never repeats the input, which may hold a token.
    throw new Error('That is not a setup code. Copy it again from Settings, Devices on your other computer.');
  }
}

// An error from below could in theory quote what it was given; this makes sure the token is not in it.
function scrub(message, secret) {
  const text = String(message || 'Something went wrong.');
  return secret && text.includes(secret) ? text.split(secret).join('[token]') : text;
}

function createLinkControl({ store, createRemote, log = () => {}, onTokenChange = async () => {} }) {
  let cached = null;
  let warned = false;

  // The token for the remote, or null. A read failure is logged once and means "no token", so the link reports auth.
  async function getToken() {
    try {
      cached ??= store.loadLinkToken();
      const token = await cached;
      warned = false;
      return token || null;
    } catch (error) {
      cached = null;
      if (!warned) log(`Link: ${scrub(error.message)}`, 'error');
      warned = true;
      return null;
    }
  }

  async function hasToken() {
    try { return await store.hasLinkToken(); } catch { return false; }
  }

  async function saveToken(input) {
    // A format problem has fixed copy; anything from the store or the Keychain is scrubbed of the token.
    const token = validateLinkToken(input?.token);
    try { await store.saveLinkToken(token); } catch (error) { throw new Error(scrub(error.message, token)); }
    cached = null;
    log('Saved the GitHub token to the Keychain.', 'success');
    await onTokenChange();
    return { hasToken: true };
  }

  async function clearToken() {
    await store.forgetLinkToken();
    cached = null;
    log('Removed the GitHub token.');
    await onTokenChange();
    return { hasToken: false };
  }

  // One authenticated GET of the repo. The repo comes from the window's field, checked like a saved one.
  async function check(input, settings) {
    const repo = validateSettings({ ...settings, link: { ...settings.link, repo: input?.repo ?? settings.link.repo } }).link.repo;
    const token = await getToken();
    if (!token) return { outcome: 'no-token', message: CHECK_MESSAGES['no-token'] };
    return checkWith(token, repo);
  }

  async function checkWith(token, repo) {
    const [owner, name] = repo.split('/');
    let outcome;
    try { outcome = await createRemote({ getToken: async () => token, owner, repo: name }).checkRepo(); } catch { outcome = 'error'; }
    if (!Object.hasOwn(CHECK_MESSAGES, outcome)) outcome = 'error';
    return { outcome, message: CHECK_MESSAGES[outcome] };
  }

  async function setupCode(settings) {
    const token = await getToken();
    if (!token || !settings.link.repo) throw new Error('Save a sync repo and a GitHub token first.');
    return `ots1-${Buffer.from(JSON.stringify([settings.link.repo, token])).toString('base64url')}`;
  }

  // Nothing is saved until GitHub lets the token into a private repo. Returns the repo for the settings.
  async function join(input, settings) {
    const { repo, token } = readSetupCode(input?.code, settings);
    const { outcome, message } = await checkWith(token, repo);
    if (outcome !== 'ok') throw new Error(message);
    await saveToken({ token });
    return repo;
  }

  return { getToken, hasToken, saveToken, clearToken, check, setupCode, join };
}

// The window's view of the link, built from known fields only.
function buildLinkState({ settings, hasToken, status, peers = [], nowMs = Date.now() }) {
  const enabled = settings.link.enabled === true;
  let state = 'off';
  if (enabled) state = hasToken ? (status?.state && status.state !== 'off' ? status.state : 'starting') : 'no-token';
  return {
    enabled, hasToken: hasToken === true, state,
    lastPushAt: status?.lastPushAt ?? null, lastPullAt: status?.lastPullAt ?? null, lastError: enabled ? String(status?.lastError || '').slice(0, 200) : '',
    peers: peers.map((peer) => {
      const banner = activeBanner(peer, nowMs);
      const name = String(peer.name || 'Another computer').slice(0, MAX_NAME);
      return {
        deviceId: String(peer.deviceId), name, platform: String(peer.platform || '').slice(0, 20),
        lastSeenAt: peer.writtenAt ?? null, clockWarning: clockWarning(name, peer.clockSkewMs),
        banner: banner ? { site: banner.site, mfaNumber: banner.mfaNumber, at: banner.at } : null,
        sites: Object.fromEntries(Object.entries(peer.health || {}).map(([site, entry]) => [site, { auth: entry.auth, lastError: String(entry.lastError || '').slice(0, 200) }])),
      };
    }),
  };
}

// This computer's banner for its replica: the first site waiting on a phone approval. The time stays put
// while the same prompt waits, so an unchanged banner never makes a push.
function nextBanner(previous, statuses, now = new Date()) {
  const waiting = statuses.filter((entry) => entry.state === 'waiting-mfa');
  const same = previous && waiting.find((entry) => entry.site === previous.site && (entry.mfaNumber || '') === previous.mfaNumber);
  if (same) return previous;
  const first = waiting[0];
  return first ? { site: first.site, mfaNumber: String(first.mfaNumber || ''), at: now.toISOString() } : null;
}

// Runs a request from another computer: a sign-in, or a sync now. A site that is off here is skipped.
// `signInForPeer` never lifts a rejected-password block: only a new password saved on this computer does.
// A sync-now for a site that a peer asked to sync under SYNC_COOLDOWN_MS ago is skipped.
function createRequestHandler({ sites, isEnabled, signInForPeer, runNow, log = () => {}, now = Date.now }) {
  let lastSync = new Map(); // site -> when a peer's sync-now last ran it, in this computer's ms
  return (request) => {
    if (!Object.hasOwn(sites, request.site)) return;
    const title = sites[request.site].title;
    const from = request.from?.name || 'Another computer';
    if (!isEnabled(request.site)) { log(`Link: ${from} asked for ${title}, which is off here.`); return; }
    if (request.type === 'sign-in') {
      log(`Link: ${from} asked this computer to sign in to ${title}.`);
      Promise.resolve().then(() => signInForPeer(request.site))
        .then((signedIn) => {
          if (!signedIn) { log(`Link: ${title} did not sign in for ${from}; if it needs you, press Sign in on this computer.`); return undefined; }
          return isEnabled(request.site) ? runNow(request.site) : undefined;
        })
        .catch((error) => log(`Link: signing in to ${title} for ${from} failed (${error.message}).`, 'error'));
      return;
    }
    if (request.type === 'sync-now') {
      const nowMs = now();
      const last = lastSync.get(request.site);
      if (last !== undefined && nowMs - last >= 0 && nowMs - last < SYNC_COOLDOWN_MS) {
        log(`Link: ${from} asked to sync ${title} moments after the last time; skipped.`);
        return;
      }
      lastSync = new Map(lastSync).set(request.site, nowMs);
      log(`Link: ${from} asked this computer to sync ${title}.`);
      Promise.resolve().then(() => runNow(request.site)).catch((error) => log(`Link: ${title} sync for ${from} failed (${error.message}).`, 'error'));
    }
  };
}

// A small JSON list beside the board (the handled request ids, the recent peer sign-ins). Written whole and renamed into place.
function handledFile(file) {
  return {
    load() {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch (error) { if (error.code === 'ENOENT') return []; throw new Error('the file is unreadable'); }
    },
    save(entries) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(entries), { mode: 0o600 });
      fs.renameSync(temporary, file);
    },
  };
}

module.exports = { createLinkControl, buildLinkState, nextBanner, createRequestHandler, handledFile, scrub };
