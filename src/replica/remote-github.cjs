'use strict';

// A small client for the GitHub contents API on one private repo, where each computer keeps its
// replica at devices/<deviceId>.json. `fetch` and the token source are injected, so nothing here
// reads the network, the clock or secure storage by itself. The token only ever goes into the
// Authorization header: it is never put in a URL, a log line or an error message.

const API = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const USER_AGENT = 'onthesamepage';
const DIRECTORY = 'devices';
const REQUEST_TIMEOUT_MS = 20000;
const DEFAULT_RATE_BACKOFF_MS = 60000;
// The largest replica a computer reads; replica-file.cjs refuses anything bigger anyway.
const MAX_FILE_BYTES = 5 * 1024 * 1024;

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const DEVICE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

class RemoteError extends Error {
  constructor(message, { status = 0, backoffMs = 0 } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.backoffMs = backoffMs;
  }
}
class RemoteAuthError extends RemoteError {}
class RemoteMissingError extends RemoteError {}
class RemoteRateLimitError extends RemoteError {}
class RemoteNetworkError extends RemoteError {}
class RemotePublicError extends RemoteError {}

function checkNames(owner, repo) {
  if (!OWNER.test(String(owner))) throw new RangeError('The repo owner is not a valid GitHub name.');
  if (!REPO.test(String(repo)) || repo === '.' || repo === '..') throw new RangeError('The repo name is not a valid GitHub name.');
}
function checkDeviceId(id) {
  if (!DEVICE_ID.test(String(id))) throw new RangeError('A device id must be a UUID.');
  return id;
}

const toBase64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const fromBase64 = (text) => Buffer.from(text, 'base64').toString('utf8');

const tooLarge = (status) => new RemoteError('The replica is larger than 5 MB.', { status });

// Reads a body as UTF-8 text, giving up (and cancelling the download) once it passes MAX_FILE_BYTES.
async function readCapped(response) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge(response.status);
  }
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) throw tooLarge(response.status);
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_FILE_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge(response.status);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

// How long to stay away after a rate limit: retry-after, else the window reset, else a minute.
function backoffFrom(headers, nowMs) {
  const retry = Number(headers.get('retry-after'));
  if (Number.isFinite(retry) && retry > 0) return Math.ceil(retry * 1000);
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return Math.max(1000, reset * 1000 - nowMs);
  return DEFAULT_RATE_BACKOFF_MS;
}

function createGithubRemote({ fetch: fetchFn, getToken, owner, repo, now = Date.now }) {
  if (typeof fetchFn !== 'function') throw new TypeError('A fetch function is required.');
  if (typeof getToken !== 'function') throw new TypeError('getToken must be a function.');
  checkNames(owner, repo);
  const base = `${API}/repos/${owner}/${repo}`;
  const cache = new Map(); // path -> { etag, value }
  const shas = new Map(); // device id -> last known blob sha

  async function request(method, path, { body, accept = 'application/vnd.github+json', etag } = {}) {
    const token = await getToken();
    if (!token) throw new RemoteAuthError('No access token for the sync repo.', { status: 401 });
    const headers = {
      Authorization: `Bearer ${token}`, Accept: accept, 'X-GitHub-Api-Version': API_VERSION, 'User-Agent': USER_AGENT,
    };
    if (etag) headers['If-None-Match'] = etag;
    if (body) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetchFn(`${base}${path}`, {
        method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new RemoteNetworkError('Could not reach GitHub.');
    }
    return response;
  }

  function failure(response) {
    const { status, headers } = response;
    const limited = status === 429 || (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.get('retry-after')));
    if (limited) return new RemoteRateLimitError('GitHub rate limit reached.', { status, backoffMs: backoffFrom(headers, now()) });
    if (status === 401 || status === 403) return new RemoteAuthError('GitHub did not accept the access token.', { status });
    if (status === 404) return new RemoteMissingError('The sync repo or file was not found.', { status });
    return new RemoteError(`GitHub answered ${status}.`, { status });
  }

  // GET with the cached ETag for this path. A 304 returns the cached value, flagged unchanged.
  async function conditionalGet(path, parse) {
    const known = cache.get(path);
    const response = await request('GET', path, { etag: known?.etag });
    if (response.status === 304 && known) return { value: known.value, unchanged: true };
    if (!response.ok) throw failure(response);
    const value = await parse(response);
    const etag = response.headers.get('etag');
    if (etag) cache.set(path, { etag, value });
    return { value, unchanged: false };
  }

  async function repoExists() {
    const response = await request('GET', '');
    if (response.ok) return true;
    if (response.status === 404) return false;
    throw failure(response);
  }

  // { files: [{ id, sha }], unchanged }. A repo with no devices folder yet is an empty list, not an error.
  async function listDevices() {
    const parse = async (response) => {
      const entries = await response.json();
      if (!Array.isArray(entries)) throw new RemoteError('GitHub sent an unexpected listing.', { status: response.status });
      return entries
        .map((entry) => ({ id: String(entry?.name ?? '').replace(/\.json$/, ''), sha: entry?.sha, type: entry?.type, name: entry?.name }))
        .filter((entry) => entry.type === 'file' && entry.name.endsWith('.json') && DEVICE_ID.test(entry.id) && typeof entry.sha === 'string')
        .map(({ id, sha }) => ({ id, sha }));
    };
    try {
      const { value, unchanged } = await conditionalGet(`/contents/${DIRECTORY}`, parse);
      return { files: value, unchanged };
    } catch (error) {
      if (!(error instanceof RemoteMissingError)) throw error;
      if (!(await repoExists())) throw new RemoteMissingError('The sync repo was not found.', { status: 404 });
      return { files: [], unchanged: false };
    }
  }

  // { text, sha } or null when the device has no file.
  async function readDevice(id) {
    checkDeviceId(id);
    const path = `/contents/${DIRECTORY}/${id}.json`;
    const parse = async (response) => {
      const meta = await response.json();
      if (typeof meta?.sha !== 'string') throw new RemoteError('GitHub sent an unexpected file.', { status: response.status });
      if (typeof meta.content === 'string' && meta.content && meta.encoding === 'base64') return { text: fromBase64(meta.content), sha: meta.sha };
      // Files over 1 MB come without content; the raw media type returns the body itself.
      const raw = await request('GET', path, { accept: 'application/vnd.github.raw+json' });
      if (!raw.ok) throw failure(raw);
      return { text: await readCapped(raw), sha: meta.sha };
    };
    try {
      const { value } = await conditionalGet(path, parse);
      shas.set(id, value.sha);
      return value;
    } catch (error) {
      if (error instanceof RemoteMissingError) { shas.delete(id); cache.delete(path); return null; }
      throw error;
    }
  }

  async function put(id, text, sha) {
    const body = { message: 'sync', content: toBase64(text), ...(sha ? { sha } : {}) };
    return request('PUT', `/contents/${DIRECTORY}/${id}.json`, { body });
  }

  // Tickets never go to a repo anyone can read. Asked once, before this link's first write.
  let isPrivate = false;
  async function requirePrivate() {
    if (isPrivate) return;
    const response = await request('GET', '');
    if (!response.ok) throw failure(response);
    if ((await response.json())?.private === false) throw new RemotePublicError(CHECK_MESSAGES.public, { status: response.status });
    isPrivate = true;
  }

  // Creates or updates devices/<id>.json. A stale or missing sha (409/422) is re-read and retried once.
  async function writeDevice(id, json) {
    checkDeviceId(id);
    await requirePrivate();
    const text = typeof json === 'string' ? json : JSON.stringify(json);
    let sha = shas.get(id) ?? (await readDevice(id))?.sha;
    let response = await put(id, text, sha);
    if (response.status === 409 || response.status === 422) {
      sha = (await readDevice(id))?.sha;
      response = await put(id, text, sha);
    }
    if (!response.ok) throw failure(response);
    const result = await response.json();
    const written = result?.content?.sha;
    if (typeof written === 'string') shas.set(id, written); else shas.delete(id);
    return { sha: written ?? null };
  }

  // Use the Git blob SHA as a compare-and-swap. A conflict means another device won this turn.
  async function reserveSource(source, deviceId) {
    checkDeviceId(deviceId);
    if (source !== 'childsmath' && source !== 'loncapa') throw new RangeError('Unknown single-session source.');
    const path = `/contents/sync-owners/${source}.json`;
    const response = await request('GET', path);
    let sha;
    const time = now();
    const leaseMs = 35 * 60 * 1000;
    if (response.ok) {
      const entry = await response.json();
      if (entry.encoding !== 'base64' || typeof entry.sha !== 'string') throw new RemoteError('The sync owner could not be read.');
      sha = entry.sha;
      const owner = JSON.parse(fromBase64(entry.content));
      if (!DEVICE_ID.test(owner?.deviceId) || !Number.isFinite(owner?.expiresAt) || owner.expiresAt > time + leaseMs + 5 * 60 * 1000) {
        throw new RemoteError('The linked device clock or sync owner is invalid.');
      }
      if (owner.deviceId !== deviceId && owner.expiresAt > time) return false;
    } else if (response.status !== 404) throw failure(response);
    const content = toBase64(JSON.stringify({ deviceId, expiresAt: time + leaseMs }));
    const written = await request('PUT', path, { body: { message: 'Reserve course sync', content, ...(sha ? { sha } : {}) } });
    if (written.status === 409 || written.status === 422) return false;
    if (!written.ok) throw failure(written);
    return true;
  }

  // One authenticated GET of the repo, for Check link. Never throws; answers with an outcome word.
  async function checkRepo() {
    let response;
    try { response = await request('GET', ''); } catch (error) {
      if (error instanceof RemoteNetworkError) return 'offline';
      return error instanceof RemoteAuthError ? 'no-token' : 'error';
    }
    if (response.ok) return (await response.json().catch(() => null))?.private === false ? 'public' : 'ok';
    const problem = failure(response);
    if (problem instanceof RemoteRateLimitError) return 'error';
    if (response.status === 401) return 'bad-token';
    if (response.status === 403 || response.status === 404) return 'no-access';
    return 'error';
  }

  return { listDevices, readDevice, writeDevice, reserveSource, checkRepo };
}

// What Check link shows for each outcome. No token, no repo name: the copy is fixed.
const CHECK_MESSAGES = Object.freeze({
  ok: 'Link works.',
  'no-token': 'Save a GitHub token first.',
  'bad-token': 'GitHub did not accept the token.',
  'no-access': 'The token cannot reach this repo.',
  public: 'This repo is public. Make it private so nobody else can read your tickets.',
  offline: 'Could not reach GitHub.',
  error: 'GitHub could not check the link right now. Try again later.',
});

module.exports = {
  createGithubRemote, CHECK_MESSAGES, RemoteError, RemoteAuthError, RemoteMissingError, RemoteRateLimitError, RemoteNetworkError, RemotePublicError, DEVICE_ID,
};
