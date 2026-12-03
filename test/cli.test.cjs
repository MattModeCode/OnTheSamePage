'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { dataDirectory } = require('../src/cli.cjs');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const TOKEN = 'e'.repeat(64);

const STATUS = { device: { id: 'x', name: 'Desk', platform: 'win32' }, generatedAt: '2026-11-18T12:00:00.000Z', sources: { avenue: { state: 'idle', lastOkAt: '2026-11-18T11:00:00.000Z', syncedBy: 'Desk' }, echo: { state: 'never', lastOkAt: null, syncedBy: null } } };
const CARDS = { cards: [{ id: 'c1', title: 'Lab 3', course: 'PHYSICS 1D03', dueAt: '2026-11-20T15:00:00.000Z', lane: 'next7' }] };

// A stand-in for the app's API: records each request and answers the routes the CLI uses.
async function withServer(run) {
  const seen = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: request.method, url: request.url, auth: request.headers.authorization, body });
      const send = (status, payload) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(payload)); };
      if (request.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'Missing or wrong bearer token.' });
      if (request.url === '/status') return send(200, STATUS);
      if (request.url.startsWith('/cards') && request.method === 'GET') return send(200, CARDS);
      if (request.url === '/cards' && request.method === 'POST') return send(201, { card: { ...JSON.parse(body), dueAt: JSON.parse(body).dueAt ?? null } });
      if (request.url === '/sync/avenue') return send(202, { accepted: true, source: 'avenue' });
      if (request.url === '/sync/echo') return send(409, { error: 'echo is switched off on this computer.' });
      return send(404, { error: 'Not found.' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try { await run({ port: server.address().port, seen }); } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

function dataFolder({ port, token = TOKEN } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-cli-'));
  if (token) fs.writeFileSync(path.join(directory, 'api-token'), `${token}\n`);
  if (port) fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ apiPort: port }));
  return directory;
}

const cli = (args, directory) => new Promise((resolve) => {
  execFile(process.execPath, [CLI, ...args], { env: { ...process.env, OTS_DATA_DIR: directory } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
});

test('status prints a short table, and --json prints the raw reply', async () => {
  await withServer(async ({ port, seen }) => {
    const directory = dataFolder({ port });
    const table = await cli(['status'], directory);
    assert.equal(table.code, 0);
    assert.match(table.stdout, /SOURCE\s+STATE/);
    assert.match(table.stdout, /avenue\s+idle\s+2026-11-18 11:00\s+Desk/);
    const raw = await cli(['status', '--json'], directory);
    assert.deepEqual(JSON.parse(raw.stdout), STATUS);
    assert.equal(seen[0].auth, `Bearer ${TOKEN}`);
    assert.ok(!table.stdout.includes(TOKEN) && !raw.stdout.includes(TOKEN) && !table.stderr.includes(TOKEN));
  });
});

test('cards lists the board and passes --since through', async () => {
  await withServer(async ({ port, seen }) => {
    const directory = dataFolder({ port });
    const result = await cli(['cards', '--since', '2026-11-01T00:00:00Z'], directory);
    assert.match(result.stdout, /Lab 3/);
    assert.match(result.stdout, /PHYSICS 1D03/);
    assert.equal(seen[0].url, '/cards?since=2026-11-01T00%3A00%3A00Z');
    assert.deepEqual(JSON.parse((await cli(['cards', '--json'], directory)).stdout), CARDS);
  });
});

test('sync asks for a source and reports a refusal in one line', async () => {
  await withServer(async ({ port, seen }) => {
    const directory = dataFolder({ port });
    const ok = await cli(['sync', 'avenue'], directory);
    assert.equal(ok.code, 0);
    assert.match(ok.stdout, /Asked avenue to sync/);
    assert.equal(seen[0].method, 'POST');
    const off = await cli(['sync', 'echo'], directory);
    assert.equal(off.code, 1);
    assert.equal(off.stderr.trim(), 'ots: echo is switched off on this computer.');
    const bad = await cli(['sync', 'nowhere'], directory);
    assert.equal(bad.code, 2);
    assert.equal(seen.length, 2, 'an unknown source never reaches the app');
  });
});

test('add sends the title, course and due date', async () => {
  await withServer(async ({ port, seen }) => {
    const result = await cli(['add', '--title', 'Read ch. 4', '--course', 'MATH 1ZC3', '--due', '2026-11-25'], dataFolder({ port }));
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Added "Read ch. 4"/);
    assert.deepEqual(JSON.parse(seen[0].body), { title: 'Read ch. 4', course: 'MATH 1ZC3', dueAt: '2026-11-25' });
    assert.equal((await cli(['add', '--course', 'X'], dataFolder({ port }))).code, 2);
  });
});

test('exits 1 with one line when the app is not running', async () => {
  const closed = await new Promise((resolve) => { const probe = http.createServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); }); });
  const result = await cli(['status'], dataFolder({ port: closed }));
  assert.equal(result.code, 1);
  assert.equal(result.stderr.trim(), 'ots: OnTheSamePage is not running. Open the app and try again.');
  assert.equal(result.stdout, '');
});

test('exits 1 with one line when the token is missing, and never prints a wrong token', async () => {
  const missing = await cli(['status'], dataFolder({ token: null }));
  assert.equal(missing.code, 1);
  assert.match(missing.stderr.trim(), /^ots: No API token found/);
  await withServer(async ({ port }) => {
    const wrong = await cli(['status'], dataFolder({ port, token: 'f'.repeat(64) }));
    assert.equal(wrong.code, 1);
    assert.equal(wrong.stderr.trim(), 'ots: The app did not accept the API token.');
    assert.ok(!wrong.stderr.includes('f'.repeat(64)));
  });
});

test('shows the usage for an unknown command or option', async () => {
  const directory = dataFolder();
  assert.equal((await cli(['dance'], directory)).code, 2);
  assert.equal((await cli([], directory)).code, 2);
  assert.match((await cli(['status', '--loud', 'yes'], directory)).stderr, /Unknown option --loud/);
});

test('the data folder follows the platform unless OTS_DATA_DIR says otherwise', () => {
  const home = '/home/sam';
  assert.equal(dataDirectory({ env: {}, platform: 'darwin', home }), path.join(home, 'Library', 'Application Support', 'OnTheSamePage'));
  assert.equal(dataDirectory({ env: { APPDATA: 'C:\\Users\\Sam\\AppData\\Roaming' }, platform: 'win32', home }), path.join('C:\\Users\\Sam\\AppData\\Roaming', 'OnTheSamePage'));
  assert.equal(dataDirectory({ env: {}, platform: 'linux', home }), path.join(home, '.config', 'OnTheSamePage'));
  assert.equal(dataDirectory({ env: { OTS_DATA_DIR: '/tmp/x' }, platform: 'darwin', home }), '/tmp/x');
});

test('the CLI works against the real API: host check, token, status, add and sync', async () => {
  const { createBoardApi } = require('../src/board/api.cjs');
  const { openBoard } = require('../src/board/store.cjs');
  const { loadOrCreateToken } = require('../src/board/token.cjs');
  const { buildStatus } = require('../src/replica/status.cjs');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-cli-real-'));
  const board = openBoard(':memory:', { deviceId: '11111111-1111-4111-8111-111111111111' });
  const asked = [];
  const api = createBoardApi({
    board, token: loadOrCreateToken(directory), port: 0,
    getStatus: () => buildStatus({ device: { id: 'a', name: 'Desk', platform: 'win32' }, localHealth: {} }),
    onSyncRequest: (source) => asked.push(source), isSourceEnabled: (source) => source !== 'echo',
  });
  const port = await api.listen();
  fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ apiPort: port }));
  try {
    const status = await cli(['status', '--json'], directory);
    assert.equal(status.code, 0, status.stderr);
    assert.equal(JSON.parse(status.stdout).device.name, 'Desk');
    const added = await cli(['add', '--title', 'Lab 4', '--course', 'PHYSICS 1D03', '--due', '2026-11-25'], directory);
    assert.equal(added.code, 0, added.stderr);
    const cards = JSON.parse((await cli(['cards', '--json'], directory)).stdout).cards;
    assert.deepEqual(cards.map((card) => card.title), ['Lab 4']);
    assert.equal((await cli(['sync', 'loncapa'], directory)).code, 0);
    assert.deepEqual(asked, ['loncapa']);
    assert.equal((await cli(['sync', 'echo'], directory)).code, 1);
    assert.equal((await cli(['cards', '--since', 'banana'], directory)).code, 1);
  } finally { await api.close(); }
});
