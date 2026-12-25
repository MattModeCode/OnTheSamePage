'use strict';

// A stand-in for the parts of GitHub's contents API the sync uses, with its real answers: 404 for an unknown
// repo or path, 401 for a bad token, 409 for a stale sha, 422 for a missing one, ETags, and base64 in 60-column lines.
//   const github = createFakeGithub(); createGithubRemote({ fetch: github.fetch, ... })
//   node test/support/fake-github.cjs [port]   serves it over HTTP, for the iPhone app in the simulator
const crypto = require('node:crypto');
const http = require('node:http');

const TOKEN = 'github_pat_test_only';
const REPO = 'student/sync-data';
const MAX_INLINE_BYTES = 1024 * 1024;

function createFakeGithub({ token = TOKEN, repo = REPO, isPrivate = true } = {}) {
  const files = new Map();
  const calls = [];
  const state = { offline: false, isPrivate };
  const shaOf = (content) => crypto.createHash('sha1').update(content).digest('hex');
  const reply = (status, body, headers = {}) => ({ status, body: status === 304 ? null : JSON.stringify(body), headers });

  function answer(method, pathname, headers, body) {
    calls.push({ method, pathname });
    if (headers.authorization !== `Bearer ${token}`) return reply(401, { message: 'Bad credentials' });
    const prefix = `/repos/${repo}`;
    if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return reply(404, { message: 'Not Found' });
    const path = pathname.slice(prefix.length);
    if (!path) return reply(200, { full_name: repo, private: state.isPrivate });
    const name = path.replace(/^\/contents\//, '');
    if (method === 'PUT') {
      const { content, sha } = JSON.parse(body);
      const current = files.get(name);
      if (current && !sha) return reply(422, { message: 'Invalid request.\n\n"sha" wasn\'t supplied.' });
      if ((current?.sha ?? sha) !== sha) return reply(409, { message: 'sha does not match' });
      const text = Buffer.from(content, 'base64').toString('utf8');
      files.set(name, { text, sha: shaOf(text) });
      return reply(current ? 200 : 201, { content: { sha: shaOf(text) } });
    }
    const file = files.get(name);
    if (file) {
      if (/raw/.test(headers.accept)) return { status: 200, body: file.text, headers: {} };
      const etag = `"${file.sha}"`;
      if (headers['if-none-match'] === etag) return reply(304, null, { etag });
      const isLarge = Buffer.byteLength(file.text) > MAX_INLINE_BYTES;
      const content = isLarge ? '' : Buffer.from(file.text).toString('base64').replace(/(.{60})/g, '$1\n');
      return reply(200, { sha: file.sha, encoding: isLarge ? 'none' : 'base64', content }, { etag });
    }
    const inside = [...files].filter(([key]) => key.startsWith(`${name}/`));
    if (!inside.length) return reply(404, { message: 'Not Found' });
    const etag = `"${shaOf(inside.map(([key, { sha }]) => key + sha).join())}"`;
    if (headers['if-none-match'] === etag) return reply(304, null, { etag });
    return reply(200, inside.map(([key, { sha }]) => ({ type: 'file', name: key.split('/').pop(), sha })), { etag });
  }

  async function fetch(url, { method = 'GET', headers = {}, body } = {}) {
    if (state.offline) throw new TypeError('fetch failed');
    const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    const result = answer(method, new URL(url).pathname, lower, body);
    return new Response(result.body, { status: result.status, headers: result.headers });
  }

  function listen(port = 0) {
    const server = http.createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const result = answer(request.method, request.url, request.headers, Buffer.concat(chunks).toString('utf8'));
      response.writeHead(result.status, { 'content-type': 'application/json', ...result.headers });
      response.end(result.body ?? undefined);
    });
    return new Promise((resolve) => { server.listen(port, '127.0.0.1', () => resolve(server)); });
  }

  return { files, calls, state, fetch, listen, token, repo };
}

if (require.main === module) {
  const port = Number(process.argv[2]) || 8787;
  createFakeGithub().listen(port).then(() => console.log(`Fake GitHub on http://localhost:${port} with repo ${REPO}`));
}

module.exports = { createFakeGithub };
