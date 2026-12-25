'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const { BoardError } = require('./store.cjs');
const { laneOf } = require('./lanes.cjs');
const { SITES } = require('../sites.cjs');
const { PROTOCOLS } = require('../mcp.cjs');

const HOST = '127.0.0.1';
const MCP_PATH = '/mcp';
// The name Docker gives this computer inside a container. Only MCP answers to it.
const DOCKER_HOST = 'host.docker.internal';
const MAX_BODY_BYTES = 64 * 1024;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
const NOTICE_STATUSES = ['unread', 'read', 'dismissed'];
const SYNC_PATH = /^\/sync\/([^/]{1,64})$/;
// One sync request per source in this window, so a looping caller cannot hammer the sites' sign-in.
const SYNC_COOLDOWN_MS = 30 * 1000;
const CARD_PATH = /^\/cards\/([0-9a-f-]{8,64})(\/done|\/reopen|\/subtasks)?$/;

function tokenMatches(header, token) {
  const given = Buffer.from(String(header || '').replace(/^Bearer\s+/i, ''));
  const wanted = Buffer.from(token);
  return given.length === wanted.length && crypto.timingSafeEqual(given, wanted);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(new BoardError('Request body too large.', 413)); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

async function readJson(request) {
  const text = await readBody(request);
  if (!text) return {};
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
    return body;
  } catch { throw new BoardError('The body must be a JSON object.'); }
}

// The board as Vega sees it. Every change goes through `onChange` so the calendar follows.
// `mcp` answers one JSON-RPC message (see mcp.cjs), served as MCP's Streamable HTTP transport.
function createBoardApi({ board, notices = null, mcp = null, token, port, now = () => new Date(), onChange = async () => {}, getStatus = null, onSyncRequest = null, isSourceEnabled = () => true }) {
  const lastSyncRequest = new Map();
  const present = (card) => {
    const { stamps, edits, reopenMark, progressDone, progressTotal, ...visible } = card;
    return { ...visible, progress: progressTotal > 0 ? { done: progressDone ?? 0, total: progressTotal } : null, lane: laneOf(card, now()) };
  };
  // The card is already saved by now, so a calendar failure must not turn into a failed request.
  const changed = async (card, change) => { try { await onChange(card, change); } catch (error) { console.error('Board change hook failed:', error.message); } };

  async function route(request, url) {
    const { pathname } = url;
    if (request.method === 'GET' && pathname === '/health') return [200, { ok: true }];
    if (pathname === MCP_PATH && mcp) {
      if (request.method !== 'POST') throw new BoardError('Send MCP messages with POST.', 405);
      const version = request.headers['mcp-protocol-version'];
      if (version && !PROTOCOLS.includes(version)) throw new BoardError('Unsupported MCP protocol version.');
      const reply = await mcp(await readBody(request));
      return reply ? [200, reply] : [202];
    }
    if (request.method === 'GET' && pathname === '/status' && getStatus) return [200, getStatus()];
    if (request.method === 'GET' && pathname === '/cards') {
      const status = url.searchParams.get('status') || undefined;
      if (status && !['todo', 'done', 'archived'].includes(status)) throw new BoardError('status must be todo, done or archived.');
      const course = url.searchParams.get('course') || undefined;
      const lane = url.searchParams.get('lane');
      const since = url.searchParams.get('since');
      if (since !== null && (!ISO_TIME.test(since) || Number.isNaN(Date.parse(since)))) throw new BoardError('since must be an ISO 8601 time.');
      const listed = since === null ? board.list({ status, course }) : board.changedSince(since)
        .filter((card) => (!status || card.status === status) && (!course || card.course.toLowerCase() === course.toLowerCase()));
      const cards = listed.map(present).filter((card) => !lane || card.lane === lane);
      return [200, { cards }];
    }
    if (request.method === 'GET' && pathname === '/notices' && notices) {
      const status = url.searchParams.get('status') || undefined;
      if (status && !NOTICE_STATUSES.includes(status)) throw new BoardError('status must be unread, read or dismissed.');
      return [200, { notices: notices.list({ status }).map(({ stamps, sourceKey, ...visible }) => visible) }];
    }
    if (request.method === 'POST' && pathname === '/cards/import') {
      const card = board.createImported(await readJson(request));
      if (!card) return [200, { card: null }];
      if (card.importUpdated) {
        await changed(card, 'edited');
        return [200, { card: present(board.get(card.id)), updated: true }];
      }
      await changed(card, 'created');
      return [201, { card: present(board.get(card.id)) }];
    }
    if (request.method === 'POST' && pathname === '/cards') {
      const card = board.create(await readJson(request));
      await changed(card, 'created');
      return [201, { card: present(board.get(card.id)) }];
    }
    const match = CARD_PATH.exec(pathname);
    if (match && request.method === 'PATCH' && !match[2]) {
      const card = board.patch(match[1], await readJson(request));
      await changed(card, 'edited');
      return [200, { card: present(board.get(card.id)) }];
    }
    if (match && request.method === 'POST' && match[2] === '/subtasks') {
      const card = board.setSubtask(match[1], await readJson(request));
      await changed(card, 'edited');
      return [200, { card: present(board.get(card.id)) }];
    }
    if (match && request.method === 'POST' && match[2]) {
      const reopening = match[2] === '/reopen';
      const card = reopening ? board.reopen(match[1]) : board.markDone(match[1]);
      await changed(card, reopening ? 'reopened' : 'done');
      return [200, { card: present(board.get(card.id)) }];
    }
    if (match && request.method === 'GET' && !match[2]) {
      const card = board.get(match[1]);
      if (!card) throw new BoardError('No such card.', 404);
      return [200, { card: present(card) }];
    }
    const sync = SYNC_PATH.exec(pathname);
    if (sync && request.method === 'POST' && onSyncRequest) {
      const [, source] = sync;
      if (!Object.hasOwn(SITES, source)) throw new BoardError(`source must be one of ${Object.keys(SITES).join(', ')}.`);
      if (!isSourceEnabled(source)) throw new BoardError(`${source} is switched off on this computer.`, 409);
      // The sync runs on in the background; the caller reads /status for how it went.
      const last = lastSyncRequest.get(source) ?? -Infinity;
      if (now().getTime() - last < SYNC_COOLDOWN_MS) throw new BoardError(`${source} was asked to sync moments ago; try again shortly.`, 429);
      lastSyncRequest.set(source, now().getTime());
      onSyncRequest(source);
      return [202, { accepted: true, source }];
    }
    throw new BoardError('Not found.', 404);
  }

  const server = http.createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    try {
      // A page in a browser cannot send this Host, so DNS rebinding cannot reach the board.
      const url = new URL(request.url, `http://${HOST}`);
      const host = request.headers.host || '';
      const bound = server.address()?.port ?? port;
      const names = [HOST, 'localhost', ...(url.pathname === MCP_PATH ? [DOCKER_HOST] : [])];
      if (!names.some((name) => host === `${name}:${bound}`)) { send(403, { error: 'Forbidden.' }); return; }
      if (!tokenMatches(request.headers.authorization, token)) { send(401, { error: 'Missing or wrong bearer token.' }); return; }
      const [status, body] = await route(request, url);
      send(status, body);
    } catch (error) {
      const known = error instanceof BoardError;
      if (!known) console.error('Board API error:', error);
      send(known ? error.code : 500, { error: known ? error.message : 'Something went wrong.' });
    }
  });

  return {
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, HOST, () => { server.off('error', reject); resolve(server.address().port); });
    }),
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections?.(); }),
  };
}

module.exports = { createBoardApi, HOST, SYNC_COOLDOWN_MS };
