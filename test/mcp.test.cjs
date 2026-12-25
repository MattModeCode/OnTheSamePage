'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { openBoard } = require('../src/board/store.cjs');
const { createBoardApi } = require('../src/board/api.cjs');
const { loadOrCreateToken } = require('../src/board/token.cjs');
const { createServer } = require('../src/mcp.cjs');

test('MCP rejects malformed messages and never executes notifications', async () => {
  const handle = createServer({ fetchFn: () => assert.fail('No board request expected') });
  const send = (method, params, id = 'request') => handle(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  assert.equal((await handle('{')).error.code, -32700);
  assert.equal((await send('ping', undefined, {})).error.code, -32600);
  assert.equal((await send('ping', [])).error.code, -32602);
  assert.equal((await send('tools/call', { name: ['list_tickets'] })).error.code, -32602);
  assert.equal((await send('tools/call', { name: 'list_tickets', arguments: [] })).error.code, -32602);
  assert.equal((await send('unknown')).error.code, -32601);
  assert.equal(await handle('{"jsonrpc":"2.0","method":"tools/call","params":{"name":"list_tickets"}}'), null);
  assert.deepEqual(await send('ping', undefined, 0), { jsonrpc: '2.0', id: 0, result: {} });
});

test('stdio discards oversized lines and resumes reading newline-delimited messages', async () => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'mcp.cjs')]);
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  const closed = once(child, 'close');
  child.stdin.write('x'.repeat(512 * 1024));
  child.stdin.end('x\n{"jsonrpc":"2.0","id":1,"method":"ping"}\r\n{"jsonrpc":"2.0","id":2,"method":"ping"}');
  assert.deepEqual(await closed, [0, null]);
  const replies = stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(replies[0].error.code, -32700);
  assert.deepEqual(replies.slice(1).map(({ id, result }) => [id, result]), [[1, {}], [2, {}]]);
});

test('the app started with mcp.cjs but without ELECTRON_RUN_AS_NODE serves MCP and exits', { timeout: 30000 }, async () => {
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const root = path.join(__dirname, '..');
  const child = spawn(require('electron'), [root, path.join(root, 'src', 'mcp.cjs')], { env });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  const closed = once(child, 'close');
  child.stdin.end('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  assert.deepEqual(await closed, [0, null]);
  assert.deepEqual(JSON.parse(stdout), { jsonrpc: '2.0', id: 1, result: {} });
});

// The real server process against a real board API on a throwaway data folder.
test('an MCP client can add, list, change and finish tickets', { timeout: 10000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-mcp-'));
  const board = openBoard(':memory:');
  let releaseChange;
  let sawChange;
  const changeStarted = new Promise((resolve) => { sawChange = resolve; });
  const changeEnds = new Promise((resolve) => { releaseChange = resolve; });
  const api = createBoardApi({
    board, token: loadOrCreateToken(directory), port: 0,
    onChange: async (card) => { if (card.title === 'Concurrent task') { sawChange(); await changeEnds; } },
  });
  t.after(async () => { releaseChange(); await api.close(); board.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const port = await api.listen();
  fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ apiPort: port }));
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'mcp.cjs')], { env: { ...process.env, OTS_DATA_DIR: directory } });
  t.after(() => child.kill());

  const waiting = [];
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      waiting.shift()(JSON.parse(buffer.slice(0, end)));
      buffer = buffer.slice(end + 1);
    }
  });
  let next = 0;
  const send = (method, params) => new Promise((resolve) => {
    waiting.push(resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++next, method, params })}\n`);
  });
  const call = async (name, args) => {
    const { result } = await send('tools/call', { name, arguments: args });
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };

  const hello = await send('initialize', { protocolVersion: '2025-06-18' });
  assert.equal(hello.result.protocolVersion, '2025-06-18');
  const { result } = await send('tools/list');
  assert.deepEqual(result.tools.map(({ name }) => name), ['create_tickets', 'list_tickets', 'get_ticket', 'list_courses', 'list_notices', 'update_ticket', 'set_subtask', 'complete_ticket', 'reopen_ticket']);

  const steps = [{ title: 'Draft', done: false }];
  const added = await call('create_tickets', { tickets: [{ title: 'Quiz', dueAt: 'someday' }, { title: 'Essay', dueAt: '2026-12-12', subtasks: steps }] });
  assert.deepEqual(added.map(({ outcome }) => outcome), ['failed', 'added']);
  assert.equal(board.list()[0].dueAt, new Date(2026, 11, 12, 23, 59).toISOString());
  assert.equal((await call('create_tickets', { tickets: [{ title: 'Essay', dueAt: '2026-12-12' }] }))[0].outcome, 'skipped');

  assert.deepEqual(added[1].subtasks, steps);
  const [{ id, subtasks }] = await call('list_tickets', {});
  assert.deepEqual(subtasks, steps);
  assert.equal((await call('update_ticket', { id, title: 'Final essay', dueAt: '' })).due, null);
  assert.deepEqual(board.get(id).subtasks, steps);
  const finished = [{ title: 'Draft', done: true }];
  assert.deepEqual((await call('update_ticket', { id, subtasks: finished })).subtasks, finished);
  assert.deepEqual(board.get(id).subtasks, finished);
  const retry = { tickets: [{ title: 'Final essay', subtasks: [...steps, { title: 'Proofread' }] }] };
  const [merged] = await call('create_tickets', retry);
  assert.equal(merged.outcome, 'updated');
  assert.equal(merged.id, id);
  assert.deepEqual(merged.subtasks, [...finished, { title: 'Proofread', done: false }]);
  assert.equal((await call('create_tickets', retry))[0].outcome, 'skipped');
  assert.deepEqual(board.list().map((item) => item.subtasks), [merged.subtasks]);
  assert.equal((await call('complete_ticket', { id })).status, 'done');
  assert.match((await call('complete_ticket', { id: '../status' })).error, /ticket id/);

  const ticket = { title: 'Concurrent task' };
  const importing = call('create_tickets', { tickets: [ticket] });
  await changeStarted;
  // This is the same board method the Paste tasks IPC uses, while the MCP request is still in flight.
  assert.equal(board.createImported(ticket), null);
  const anotherServer = createServer({ directory });
  const duplicate = await anotherServer(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_tickets', arguments: { tickets: [ticket] } } }));
  assert.equal(JSON.parse(duplicate.result.content[0].text)[0].outcome, 'skipped');
  releaseChange();
  assert.equal((await importing)[0].outcome, 'added');
  assert.equal(board.list().filter(({ title }) => title === ticket.title).length, 1);
});

// A client in a Docker container: the app's own HTTP endpoint, reached under Docker's name for this computer.
test('a container reaches MCP over HTTP with the token, and nothing else', { timeout: 10000 }, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-mcp-http-'));
  const board = openBoard(':memory:');
  const token = loadOrCreateToken(directory);
  const api = createBoardApi({ board, token, port: 0, mcp: createServer({ directory }) });
  t.after(async () => { await api.close(); board.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  const port = await api.listen();
  fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ apiPort: port }));

  const send = ({ message, method = 'POST', route = '/mcp', headers }) => new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, method, path: route, headers: { host: `host.docker.internal:${port}`, authorization: `Bearer ${token}`, ...headers } }, async (response) => {
      const body = Buffer.concat(await response.toArray()).toString('utf8');
      resolve({ status: response.statusCode, body: body && JSON.parse(body) });
    }).on('error', reject);
    request.end(message && JSON.stringify({ jsonrpc: '2.0', ...message }));
  });
  const ping = { id: 1, method: 'ping' };
  assert.equal((await send({ message: ping, headers: { authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await send({ message: ping, headers: { host: `evil.example:${port}` } })).status, 403);
  assert.equal((await send({ method: 'GET', route: '/cards' })).status, 403);
  assert.equal((await send({ method: 'GET' })).status, 405);
  assert.equal((await send({ message: ping, headers: { 'mcp-protocol-version': '1999-01-01' } })).status, 400);
  assert.deepEqual(await send({ message: { method: 'notifications/initialized' } }), { status: 202, body: '' });
  assert.equal((await send({ message: { id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } } })).body.result.serverInfo.name, 'onthesamepage');

  const call = async (name, args = {}) => {
    const { result } = (await send({ message: { id: 1, method: 'tools/call', params: { name, arguments: args } }, headers: { 'mcp-protocol-version': '2025-11-25' } })).body;
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  const [{ id }] = await call('create_tickets', { tickets: [{ title: 'Poster', course: 'Side project', dueAt: '2026-12-20' }, { title: 'Essay', course: 'ENGLISH 1A03' }] });
  // Calls at the same time each keep the other's subtask.
  await Promise.all(['Print', 'Draft'].map((title) => call('set_subtask', { id, title })));
  await call('set_subtask', { id, title: 'Draft', done: true });
  assert.deepEqual((await call('get_ticket', { id })).subtasks.toSorted((a, b) => a.title.localeCompare(b.title)), [{ title: 'Draft', done: true }, { title: 'Print', done: false }]);
  assert.match((await call('set_subtask', { id, title: ' ' })).error, /title/);
  assert.deepEqual((await call('list_tickets', { course: 'side project' })).map(({ title }) => title), ['Poster']);
  assert.deepEqual((await call('list_tickets', { search: 'draft' })).map(({ title }) => title), ['Poster']);
  assert.equal((await call('complete_ticket', { id })).status, 'done');
  assert.deepEqual((await call('list_courses')).map(({ course, open }) => [course, open]).toSorted(), [['ENGLISH 1A03', 1], ['Side project', 0]]);
  assert.equal((await call('reopen_ticket', { id })).status, 'todo');
});
