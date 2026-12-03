'use strict';

// The file one computer publishes at devices/<deviceId>.json. Built from known fields only, so a
// local-only column (calendarEventId, reopenMark) can never leak; parsed strictly, because it is
// written by another computer and read here.

const { toReplica, toNoticeReplica } = require('./merge.cjs');

const SCHEMA = 2;
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_CARDS = 20000;
const MAX_REQUESTS = 20;
const MAX_NOTICES = 5000;
const MAX_HASHES = 5000;
const HASH = /^[0-9a-f]{64}$/;
const NOTICE_STATUSES = Object.freeze(['unread', 'read', 'dismissed']);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SITE_ID = /^[a-z][a-z0-9]{0,23}$/;
const AUTH_STATES = Object.freeze(['signed-in', 'signed-out', 'unknown', 'signing-in', 'waiting-mfa', 'blocked', 'disabled']);
const STATUSES = Object.freeze(['todo', 'done', 'archived']);
const SOURCES = Object.freeze(['avenue', 'echo', 'childsmath', 'loncapa', 'ai', 'manual']);
const REQUEST_TYPES = Object.freeze(['sync-now', 'sign-in']);
const MFA_NUMBER = /^\d{0,6}$/;

class ReplicaError extends Error {}

// Text from another computer that goes into an error or a log line: at most 60 characters.
const MAX_QUOTED = 60;
const quoted = (value) => String(value).slice(0, MAX_QUOTED);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const isoOrNull = (value) => {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
};

function cleanHealth(input) {
  const out = {};
  if (!isRecord(input)) return out;
  for (const [site, entry] of Object.entries(input).slice(0, 12)) {
    if (!SITE_ID.test(site) || !isRecord(entry)) continue;
    out[site] = {
      lastOkAt: isoOrNull(entry.lastOkAt), lastAttemptAt: isoOrNull(entry.lastAttemptAt),
      lastError: text(entry.lastError, 200), auth: AUTH_STATES.includes(entry.auth) ? entry.auth : 'unknown',
      enabled: entry.enabled !== false, running: entry.running === true,
    };
  }
  return out;
}

// A sign-in waiting for a phone approval: which site, the number to enter (may be empty) and since when.
function cleanBanner(input) {
  if (!isRecord(input) || !SITE_ID.test(input.site ?? '') || typeof input.mfaNumber !== 'string' || !MFA_NUMBER.test(input.mfaNumber)) return null;
  const at = isoOrNull(input.at);
  return at ? { site: input.site, mfaNumber: input.mfaNumber, at } : null;
}

function cleanRequests(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, MAX_REQUESTS).flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id || entry.id.length > 64) return [];
    if (!REQUEST_TYPES.includes(entry.type) || !SITE_ID.test(entry.site ?? '') || !isoOrNull(entry.at)) return [];
    const target = typeof entry.target === 'string' && UUID.test(entry.target) ? entry.target : null;
    return [{ id: entry.id, type: entry.type, site: entry.site, at: isoOrNull(entry.at), target }];
  });
}

// A card that could not be stored anyway is dropped here, one at a time, rather than failing the file.
function isCardShape(card) {
  return isRecord(card) && typeof card.id === 'string' && card.id.length > 0 && card.id.length <= 64
    && STATUSES.includes(card.status) && SOURCES.includes(card.source)
    && typeof card.sourceKey === 'string' && card.sourceKey.length > 0
    && typeof card.title === 'string' && card.title.trim().length > 0;
}

// A notice that could not be stored anyway is dropped here, one at a time.
function isNoticeShape(notice) {
  return isRecord(notice) && typeof notice.id === 'string' && UUID.test(notice.id) && NOTICE_STATUSES.includes(notice.status)
    && typeof notice.title === 'string' && notice.title.trim().length > 0 && notice.title.length <= 200
    && (notice.summary === null || notice.summary === undefined || (typeof notice.summary === 'string' && notice.summary.length <= 400))
    && (notice.url === null || notice.url === undefined || (typeof notice.url === 'string' && notice.url.length <= 500 && notice.url.startsWith('https://')));
}

// Order is kept (newest first), so the cut at MAX_HASHES drops the oldest, as the local store does.
const cleanHashes = (hashes) => [...new Set((Array.isArray(hashes) ? hashes : []).filter((hash) => typeof hash === 'string' && HASH.test(hash)))].slice(0, MAX_HASHES);

function buildReplica({ deviceId, name, platform, now = new Date(), cards = [], notices = [], readHashes = [], health = {}, banner = null, requests = [] }) {
  if (!UUID.test(deviceId)) throw new ReplicaError('A replica needs a device id.');
  return {
    schema: SCHEMA, deviceId, name: text(name, 80), platform: text(platform, 20), writtenAt: now.toISOString(),
    cards: [...cards].map(toReplica).sort((a, b) => (a.id < b.id ? -1 : 1)),
    notices: [...notices].map(toNoticeReplica).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, MAX_NOTICES),
    readHashes: cleanHashes(readHashes),
    health: cleanHealth(health), banner: cleanBanner(banner), requests: cleanRequests(requests),
  };
}

const serializeReplica = (replica) => JSON.stringify(replica);

// Everything that makes a push worth sending: the file minus its write time and the cards' local write times.
function replicaDigest(replica) {
  return JSON.stringify({ ...replica, writtenAt: null, cards: replica.cards.map((card) => ({ ...card, updatedAt: null })) });
}

function parseReplica(raw) {
  if (typeof raw !== 'string') throw new ReplicaError('The replica is not text.');
  if (Buffer.byteLength(raw, 'utf8') > MAX_BYTES) throw new ReplicaError('The replica is larger than 5 MB.');
  let data;
  try { data = JSON.parse(raw); } catch { throw new ReplicaError('The replica is not valid JSON.'); }
  if (!isRecord(data)) throw new ReplicaError('The replica is not an object.');
  if (data.schema !== SCHEMA) throw new ReplicaError(`The replica uses schema ${quoted(data.schema)}, not ${SCHEMA}.`);
  if (typeof data.deviceId !== 'string' || !UUID.test(data.deviceId)) throw new ReplicaError('The replica has no valid device id.');
  if (!Array.isArray(data.cards) || data.cards.length > MAX_CARDS) throw new ReplicaError('The replica cards are missing or too many.');
  if (!isoOrNull(data.writtenAt)) throw new ReplicaError('The replica has no write time.');
  const cards = [];
  let dropped = 0;
  for (const card of data.cards) {
    if (!isCardShape(card)) { dropped += 1; continue; }
    try { cards.push(toReplica(card)); } catch { dropped += 1; }
  }
  return {
    schema: SCHEMA, deviceId: data.deviceId, name: text(data.name, 80), platform: text(data.platform, 20), writtenAt: isoOrNull(data.writtenAt),
    cards, dropped,
    notices: (Array.isArray(data.notices) ? data.notices.slice(0, MAX_NOTICES) : []).filter(isNoticeShape).map(toNoticeReplica),
    readHashes: cleanHashes(data.readHashes),
    health: cleanHealth(data.health), banner: cleanBanner(data.banner),
    requests: cleanRequests(data.requests),
  };
}

module.exports = { SCHEMA, MAX_BYTES, AUTH_STATES, REQUEST_TYPES, ReplicaError, cleanBanner, buildReplica, serializeReplica, replicaDigest, parseReplica };
