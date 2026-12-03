'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createGithubRemote, RemoteAuthError, RemoteMissingError, RemoteRateLimitError, RemoteNetworkError,
} = require('../src/replica/remote-github.cjs');

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const SECRET = 'ghp_supersecrettoken';

const reply = (status, body, headers = {}) => new Response(status === 304 ? null : JSON.stringify(body ?? {}), { status, headers });

// A fake GitHub: files by path, with sha and a changing ETag. `script` can force an answer for one call.
function fakeGithub({ repoExists = true } = {}) {
  const files = new Map();
  const calls = [];
  let counter = 0;
  const script = [];
  const fetchFn = async (url, init = {}) => {
    const path = new URL(url).pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '');
    calls.push({ method: init.method, path, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const forced = script.shift();
    if (forced) return typeof forced === 'function' ? forced() : forced;
    if (!repoExists) return reply(404, {});
    if (path === '') return reply(200, {});
    if (path === '/contents/devices') {
      if (!files.size) return reply(404, {});
      const etag = `"dir-${[...files.values()].map((f) => f.sha).join('')}"`;
      if (init.headers['If-None-Match'] === etag) return reply(304, null, { etag });
      return reply(200, [...files].map(([name, f]) => ({ name: name.split('/').pop(), sha: f.sha, type: 'file' })), { etag });
    }
    const file = files.get(path);
    if (init.method === 'PUT') {
      if (file && init.headers && JSON.parse(init.body).sha !== file.sha) return reply(409, {});
      if (!file && JSON.parse(init.body).sha) return reply(422, {});
      counter += 1;
      const sha = `sha${counter}`;
      files.set(path, { sha, content: JSON.parse(init.body).content });
      return reply(200, { content: { sha } });
    }
    if (!file) return reply(404, {});
    return reply(200, { sha: file.sha, content: file.content, encoding: 'base64' }, { etag: `"f-${file.sha}"` });
  };
  return { fetchFn, files, calls, script };
}

const remoteFor = (fake, extra = {}) => createGithubRemote({ fetch: fake.fetchFn, getToken: async () => SECRET, owner: 'Someone', repo: 'sync-data', ...extra });

test('sends the auth, version, accept and user-agent headers', async () => {
  const fake = fakeGithub();
  await remoteFor(fake).writeDevice(ID_A, { hello: 1 });
  const { headers } = fake.calls.at(-1);
  assert.equal(headers.Authorization, `Bearer ${SECRET}`);
  assert.equal(headers['X-GitHub-Api-Version'], '2022-11-28');
  assert.equal(headers.Accept, 'application/vnd.github+json');
  assert.equal(headers['User-Agent'], 'onthesamepage');
});

test('writes then reads a device file, updating with the stored sha', async () => {
  const fake = fakeGithub();
  const remote = remoteFor(fake);
  await remote.writeDevice(ID_A, '{"n":1}');
  await remote.writeDevice(ID_A, '{"n":2}');
  const puts = fake.calls.filter((call) => call.method === 'PUT');
  assert.equal(puts[0].body.sha, undefined);
  assert.equal(puts[1].body.sha, 'sha1');
  assert.deepEqual(await remote.readDevice(ID_A), { text: '{"n":2}', sha: 'sha2' });
  assert.equal(await remote.readDevice(ID_B), null);
});

test('an unchanged directory listing is a 304 and serves the cached list', async () => {
  const fake = fakeGithub();
  const remote = remoteFor(fake);
  await remote.writeDevice(ID_A, '{}');
  const first = await remote.listDevices();
  const second = await remote.listDevices();
  assert.deepEqual(first, { files: [{ id: ID_A, sha: 'sha1' }], unchanged: false });
  assert.deepEqual(second, { files: [{ id: ID_A, sha: 'sha1' }], unchanged: true });
  assert.ok(fake.calls.filter((c) => c.path === '/contents/devices').at(-1).headers['If-None-Match']);
});

test('retries once with a fresh sha when the write conflicts', async () => {
  const fake = fakeGithub();
  const remote = remoteFor(fake);
  await remote.writeDevice(ID_A, '{"n":1}');
  fake.files.set(`/contents/devices/${ID_A}.json`, { sha: 'moved', content: Buffer.from('{}').toString('base64') });
  const result = await remote.writeDevice(ID_A, '{"n":2}');
  assert.ok(result.sha);
  assert.equal(fake.calls.filter((c) => c.method === 'PUT').length, 3);
});

test('gives up after one retry', async () => {
  const fake = fakeGithub();
  const remote = remoteFor(fake);
  await remote.writeDevice(ID_A, '{}');
  fake.script.push(reply(409), () => reply(200, { sha: 'x', content: '', encoding: 'base64' }), reply(409));
  await assert.rejects(remote.writeDevice(ID_A, '{}'), (error) => error.status === 409);
});

test('maps 401 and 403 to an auth error, 404 on the repo to a missing error', async () => {
  const bad = fakeGithub();
  bad.script.push(reply(401, {}));
  await assert.rejects(remoteFor(bad).listDevices(), RemoteAuthError);
  const forbidden = fakeGithub();
  forbidden.script.push(reply(403, {}));
  await assert.rejects(remoteFor(forbidden).listDevices(), RemoteAuthError);
  await assert.rejects(remoteFor(fakeGithub({ repoExists: false })).listDevices(), RemoteMissingError);
});

test('a repo with no devices folder yet lists as empty', async () => {
  assert.deepEqual(await remoteFor(fakeGithub()).listDevices(), { files: [], unchanged: false });
});

test('a missing token is an auth error without calling the network', async () => {
  const fake = fakeGithub();
  await assert.rejects(remoteFor(fake, { getToken: async () => null }).listDevices(), RemoteAuthError);
  assert.equal(fake.calls.length, 0);
});

test('rate limits carry a backoff hint from retry-after or the reset time', async () => {
  const a = fakeGithub();
  a.script.push(reply(429, {}, { 'retry-after': '30' }));
  await assert.rejects(remoteFor(a).listDevices(), (e) => e instanceof RemoteRateLimitError && e.backoffMs === 30000);
  const b = fakeGithub();
  b.script.push(reply(403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1000' }));
  await assert.rejects(remoteFor(b, { now: () => 400000 }).listDevices(), (e) => e instanceof RemoteRateLimitError && e.backoffMs === 600000);
});

test('network failures become a short typed error', async () => {
  const remote = createGithubRemote({ fetch: async () => { throw new TypeError('fetch failed'); }, getToken: async () => SECRET, owner: 'a', repo: 'b' });
  await assert.rejects(remote.listDevices(), RemoteNetworkError);
});

test('validates owner, repo and device ids before building a URL', async () => {
  const fake = fakeGithub();
  const make = (owner, repo) => () => createGithubRemote({ fetch: fake.fetchFn, getToken: async () => SECRET, owner, repo });
  assert.throws(make('../etc', 'x'), RangeError);
  assert.throws(make('-bad', 'x'), RangeError);
  assert.throws(make('ok', '..'), RangeError);
  assert.throws(make('ok', 'a/b'), RangeError);
  await assert.rejects(remoteFor(fake).readDevice('../../x'), RangeError);
  await assert.rejects(remoteFor(fake).writeDevice('nope', '{}'), RangeError);
  assert.equal(fake.calls.length, 0);
});

test('error messages never contain the token', async () => {
  for (const status of [401, 403, 404, 500, 429]) {
    const fake = fakeGithub();
    fake.script.push(reply(status, { message: SECRET }));
    if (status === 404) fake.script.push(reply(404, {}));
    await assert.rejects(remoteFor(fake).listDevices(), (error) => !error.message.includes(SECRET) && !String(error.stack).includes(SECRET));
  }
});

test('a large file read raw is streamed and dropped, download cancelled, once it passes 5 MB', async () => {
  const meta = () => reply(200, { sha: 'big', content: '', encoding: 'none' });
  let cancelled = false;
  let pulled = 0;
  const chunk = new Uint8Array(1024 * 1024).fill(32);
  const endless = () => new Response(new ReadableStream({
    pull(controller) { pulled += 1; controller.enqueue(chunk); },
    cancel() { cancelled = true; },
  }), { status: 200 });
  const fake = fakeGithub();
  fake.script.push(meta, endless);
  await assert.rejects(remoteFor(fake).readDevice(ID_A), /larger than 5 MB/);
  assert.equal(cancelled, true);
  assert.ok(pulled <= 7, `stopped reading after ${pulled} MB`);

  const declared = fakeGithub();
  let bodyCancelled = false;
  declared.script.push(meta, () => new Response(new ReadableStream({ cancel() { bodyCancelled = true; } }), { status: 200, headers: { 'content-length': String(6 * 1024 * 1024) } }));
  await assert.rejects(remoteFor(declared).readDevice(ID_A), /larger than 5 MB/);
  assert.equal(bodyCancelled, true, 'a declared size over the cap is refused before reading');

  const small = fakeGithub();
  small.script.push(meta, () => new Response('{"ok":true}', { status: 200 }));
  assert.deepEqual(await remoteFor(small).readDevice(ID_A), { text: '{"ok":true}', sha: 'big' });
});

test('only one linked computer wins a concurrent source reservation and a peer takes over after expiry', async () => {
  let time = Date.UTC(2026, 10, 26);
  let stored;
  let sha = 0;
  const fetch = async (_url, init) => {
    if (init.method === 'GET') {
      return stored ? Response.json(stored) : new Response(null, { status: 404 });
    }
    const { sha: expected, content } = JSON.parse(init.body);
    if (expected !== stored?.sha) return new Response(null, { status: 409 });
    stored = { sha: String(++sha), content, encoding: 'base64' };
    return Response.json({}, { status: 201 });
  };
  const make = () => createGithubRemote({ fetch, getToken: () => SECRET, owner: 'Someone', repo: 'sync-data', now: () => time });
  const first = make();
  const second = make();
  const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  assert.deepEqual(await Promise.all([first.reserveSource('loncapa', a), second.reserveSource('loncapa', b)]), [true, false]);
  assert.equal(await second.reserveSource('loncapa', b), false);
  assert.equal(await first.reserveSource('loncapa', a), true);
  time += 36 * 60 * 1000;
  assert.equal(await second.reserveSource('loncapa', b), true);
  assert.equal(await first.reserveSource('loncapa', a), false);
});
