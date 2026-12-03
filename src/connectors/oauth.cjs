'use strict';

const crypto = require('node:crypto');
const http = require('node:http');

class ConnectionError extends Error {
  constructor(message, { reconnect = false, status = 0 } = {}) {
    super(message);
    this.reconnect = reconnect;
    this.status = status;
  }
}

const random = () => crypto.randomBytes(32).toString('base64url');

async function authorize(provider, openBrowser, signal) {
  const verifier = random();
  const state = random();
  let finish;
  const callback = new Promise((resolve) => { finish = resolve; });
  const server = http.createServer((request, response) => {
    let url;
    try { url = new URL(request.url ?? '/', 'http://localhost'); }
    catch { response.writeHead(400).end(); return; }
    const valid = request.method === 'GET' && url.pathname === '/oauth/callback'
      && request.headers.host === new URL(redirect).host
      && url.searchParams.get('state') === state;
    if (!valid) { response.writeHead(404).end(); return; }
    const code = url.searchParams.get('code');
    response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(code ? 'Return to OnTheSamePage to continue.' : 'Sign-in was not completed. Return to OnTheSamePage.');
    finish(code && !url.searchParams.has('error') ? { code, clientId: url.searchParams.get('client_id') } : null);
  });
  const cancel = () => finish(null);
  signal?.addEventListener('abort', cancel, { once: true });
  let redirect;
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    redirect = `http://127.0.0.1:${server.address().port}/oauth/callback`;
    const url = new URL(provider.authorize);
    url.search = new URLSearchParams({
      client_id: provider.clientId, redirect_uri: redirect, response_type: 'code',
      scope: provider.scopes, state, code_challenge_method: 'S256',
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
      ...provider.authParams,
    });
    if (signal?.aborted) throw new ConnectionError('Sign-in was cancelled.');
    await openBrowser(url.href);
    timeout = setTimeout(() => finish(null), 180_000);
    const reply = await callback;
    if (!reply) throw new ConnectionError('Sign-in was cancelled or timed out.');
    return { grant_type: 'authorization_code', code: reply.code, code_verifier: verifier, redirect_uri: redirect, ...(provider.returnClientId && { client_id: reply.clientId }) };
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(timeout);
    server.closeAllConnections();
    server.close();
  }
}

async function tokenRequest(provider, form, fetch) {
  const response = await fetch(provider.token, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    body: new URLSearchParams({
      client_id: provider.clientId,
      ...(provider.clientSecret ? { client_secret: provider.clientSecret } : {}),
      ...form,
    }),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok || typeof value.access_token !== 'string') {
    const reconnect = ['invalid_grant', 'interaction_required', 'consent_required'].includes(value.error);
    throw new ConnectionError(reconnect ? 'Reconnect your account to continue syncing.' : 'The provider could not complete sign-in.', { reconnect, status: response.status });
  }
  return {
    access: value.access_token,
    refresh: typeof value.refresh_token === 'string' ? value.refresh_token : form.refresh_token,
    expiresAt: Date.now() + (Number(value.expires_in) || 3600) * 1000,
  };
}

function createOAuth(provider, { fetch, openBrowser, load, save }) {
  let update;
  let generation = 0;
  const replace = async (value, expected) => {
    if (generation !== expected) throw new ConnectionError('The connection was closed.');
    await save(value);
    return value.access;
  };

  return {
    async connect(signal) {
      const expected = ++generation;
      const form = await authorize(provider, openBrowser, signal);
      const grant = await tokenRequest(provider, form, fetch);
      if (signal?.aborted) throw new ConnectionError('Sign-in was cancelled.');
      if (!grant.refresh) throw new ConnectionError('Approve offline access to keep this connector in sync.');
      return replace(grant, expected);
    },
    async access({ rejected } = {}) {
      if (!update) {
        const expected = generation;
        update = (async () => {
          const grant = await load();
          if (!grant?.refresh) throw new ConnectionError('Connect your account first.', { reconnect: true });
          if (grant.access !== rejected && grant.expiresAt > Date.now() + 60_000) return grant.access;
          return replace(await tokenRequest(provider, { grant_type: 'refresh_token', refresh_token: grant.refresh }, fetch), expected);
        })().finally(() => { update = null; });
      }
      return update;
    },
    async disconnect() {
      generation++;
      await update?.catch(() => {});
      await save(null);
    },
  };
}

module.exports = { createOAuth, authorize, ConnectionError };
