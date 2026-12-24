'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { authorize, createOAuth } = require('../src/connectors/oauth.cjs');
const { createApi, calendarAdapter, teamsAdapter, digest } = require('../src/connectors/sync.cjs');
const { appleAdapter, eventData, appleFetch, validCredentials } = require('../src/connectors/icloud.cjs');
const { sourceProgress } = require('../src/board/auto-done.cjs');

const card = {
  id: 'card-1', title: 'Essay', dueAt: '2026-12-08T19:00:00.000Z', course: 'Writing',
  source: 'avenue', submittedAt: '2026-12-01T19:00:00.000Z',
};

test('browser sign-in uses a loopback callback, PKCE and validated state', async () => {
  const form = await authorize({ authorize: 'https://login.example.com/auth', clientId: 'test', scopes: 'scope' }, async (location) => {
    const url = new URL(location);
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    const callback = new URL(url.searchParams.get('redirect_uri'));
    assert.equal(callback.hostname, '127.0.0.1');
    callback.searchParams.set('state', 'incorrect');
    assert.equal((await fetch(callback)).status, 404);
    callback.searchParams.set('state', url.searchParams.get('state'));
    callback.searchParams.set('code', 'provider-code');
    assert.equal((await fetch(callback)).status, 200);
  });
  assert.equal(form.code, 'provider-code');
  assert.ok(form.code_verifier.length > 32);
});

test('concurrent sync calls share one rotated token and preserve its refresh grant', async () => {
  let grant = { access: 'expired', refresh: 'old', expiresAt: 0 };
  let calls = 0;
  const auth = createOAuth({ token: 'https://login.example.com/token', clientId: 'test' }, {
    fetch: async (_url, { body }) => {
      calls++;
      assert.equal(body.get('refresh_token'), 'old');
      return Response.json({ access_token: 'new-access', refresh_token: 'rotated' });
    },
    load: async () => grant,
    save: async (value) => { grant = value; },
  });
  assert.deepEqual(await Promise.all([auth.access(), auth.access()]), ['new-access', 'new-access']);
  assert.equal(calls, 1);
  assert.equal(grant.refresh, 'rotated');
  await auth.disconnect();
  assert.equal(grant, null);
});

test('authenticated requests reject an external pagination URL and retry one 401', async () => {
  const auth = { access: async (input) => input?.rejected ? 'fresh' : 'old' };
  const requests = [];
  const api = createApi('https://graph.microsoft.com/v1.0/', auth, async (url, options) => {
    requests.push([url, options.headers.Authorization]);
    return options.headers.Authorization === 'Bearer old' ? new Response(null, { status: 401 }) : Response.json({ value: [] });
  });
  await assert.rejects(api('https://other.example.com/v1.0/resource'), /unexpected address/);
  await api('me/calendars');
  assert.deepEqual(requests.map(([, header]) => header), ['Bearer old', 'Bearer fresh']);
});

function checkTimes(body, dueAt, outlook = false) {
  const time = (dateTime) => outlook ? { dateTime: dateTime.slice(0, -1), timeZone: 'UTC' } : { dateTime };
  assert.deepEqual(body.start, time(dueAt));
  assert.deepEqual(body.end, time(new Date(Date.parse(dueAt) + 30 * 60_000).toISOString()));
}

const moved = { ...card, dueAt: '2026-12-10T23:59:00.000Z' };

test('Google reuses a deterministic event ID and publishes progress on update', async () => {
  const calls = [];
  const calendar = calendarAdapter('google', async (path, options) => {
    calls.push([path, options]);
    return { status: options.method === 'POST' ? 409 : 200, data: {} };
  });
  const key = await calendar.put('writing@example.com', card);
  assert.equal(calls[0][1].body.id, key);
  assert.ok(calls[1][0].endsWith(key));
  assert.match(calls[1][1].body.description, /Submitted on Brightspace/);
  checkTimes(calls[0][1].body, card.dueAt);
  checkTimes(calls[1][1].body, card.dueAt);
  assert.equal(await calendar.put('writing@example.com', moved, key), key);
  checkTimes(calls[2][1].body, moved.dueAt);
  assert.equal(calls.filter(([, options]) => options.method === 'POST').length, 1);
});

test('Outlook finds an event from another device before attempting to create one', async () => {
  const calls = [];
  const calendar = calendarAdapter('outlook', async (path, options) => {
    calls.push([path, options]);
    return { status: 200, data: { value: [{ id: 'written-by-peer' }] } };
  });
  assert.equal(await calendar.put('writing', card), 'written-by-peer');
  assert.match(decodeURIComponent(calls[0][0]), /singleValueExtendedProperties/);
  assert.equal(calls[1][1].method, 'PATCH');
  checkTimes(calls[1][1].body, card.dueAt, true);
  assert.equal(await calendar.put('writing', moved, 'written-by-peer'), 'written-by-peer');
  checkTimes(calls[2][1].body, moved.dueAt, true);
});

test('Teams fetches only followed teams and imports plain-text posts with provider links', async () => {
  const requests = [];
  const teams = teamsAdapter(async (path) => {
    requests.push(path);
    if (path.startsWith('me/joinedTeams')) return { data: { value: [{ id: 'ours', displayName: 'Writing' }, { id: 'other' }] } };
    if (!path.includes('/messages')) return { data: { value: [{ id: 'general', displayName: 'General' }] } };
    return { data: { value: [{ id: 'post', messageType: 'message', body: { content: '<p>Hello &amp; welcome.</p>' }, webUrl: 'https://teams.microsoft.com/l/message/post' }] } };
  });
  const [post] = await teams.posts(['ours']);
  assert.equal(post.sourceKey, 'teams:ours:general:post');
  assert.equal(post.summary, 'Hello & welcome.');
  assert.ok(!requests.some((path) => path.includes('/other/')));
});

test('iCloud uploads the same event key and uses its ETag for an update', async () => {
  const calls = [];
  let url;
  let body;
  const adapter = appleAdapter(async (input, options) => {
    calls.push(options);
    url = input;
    if (options.headers['If-None-Match']) {
      body = options.body;
      return new Response(null, { status: 412 });
    }
    if (!options.method) return new Response(body, { headers: { ETag: '"version-1"' } });
    return new Response(null, { status: 204 });
  }, async () => validCredentials({ username: 'student@example.com', password: 'abcd-efgh-ijkl-mnop' }));
  const key = await adapter.put('https://p01-caldav.icloud.com/calendar/', card);
  assert.ok(url.endsWith(`${key}.ics`));
  assert.equal(calls[2].headers['If-Match'], '"version-1"');
  assert.match(body, /Submitted on Brightspace/);
  for (const index of [0, 2]) {
    assert.match(calls[index].body, /DTSTART:20261208T190000Z/);
    assert.match(calls[index].body, /DTEND:20261208T193000Z/);
  }
  assert.equal(await adapter.put('https://p01-caldav.icloud.com/calendar/', moved), key);
  assert.match(calls[5].body, /DTSTART:20261210T235900Z/);
  assert.match(calls[5].body, /DTEND:20261211T002900Z/);
  assert.match(eventData({ ...card, title: 'a, b; c\nline' }, 'key'), /SUMMARY:a\\, b\\; c\\nline/);
});

test('iCloud prevents credential forwarding to a non-Apple redirect', async () => {
  let count = 0;
  await assert.rejects(appleFetch(async () => {
    count++;
    return new Response(null, { status: 307, headers: { Location: 'https://other.example.com/caldav' } });
  }, 'https://caldav.icloud.com', { headers: { Authorization: 'Basic opaque' } }), /unexpected address/);
  assert.equal(count, 1);
});

test('iCloud uses the constrained HTTPS fetch during calendar discovery', async () => {
  let observed;
  class Client {
    constructor(options) { observed = options; }
    async login() { assert.equal(typeof observed.fetch, 'function'); }
    async fetchCalendars() { return [{ url: 'https://p01-caldav.icloud.com/first', displayName: 'School', components: ['VEVENT'] }]; }
  }
  const adapter = appleAdapter(async () => { throw new Error('should never reach an external destination'); },
    async () => ({ username: 'student@example.com', password: 'abcd-efgh-ijkl-mnop' }), Client);
  assert.deepEqual(await adapter.choices(), [{ id: 'https://p01-caldav.icloud.com/first/', name: 'School' }]);
  await assert.rejects(observed.fetch('https://other.example.com'), /unexpected address/);
});

test('Teams reports school approval when all followed channels deny access', async () => {
  const teams = teamsAdapter(async (path) => {
    if (path.startsWith('me/joinedTeams')) return { data: { value: [{ id: 'ours' }] } };
    if (!path.includes('/messages')) return { data: { value: [{ id: 'general' }] } };
    throw Object.assign(new Error('Forbidden'), { status: 403 });
  });
  await assert.rejects(teams.posts(['ours']), { message: /school needs to approve/, reconnect: true });
});

test('Teams, Google and Outlook use the full connect, select and sync lifecycle', async (t) => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const os = require('node:os');
  const { createConnectorService } = require('../src/connectors/service.cjs');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ots-cloud-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const posts = [];
  const writes = [];
  let createdCalendar = false;
  const authRequests = [];
  const options = {
    store: { directory, write: (file, value) => fs.writeFile(path.join(directory, file), value), encryptionAvailable: async () => true },
    secureStorage: { encryptString: (value) => Buffer.from(value), decryptString: (value) => value.toString() },
    env: { OTS_MICROSOFT_CLIENT_ID: 'outlook-client', OTS_TEAMS_CLIENT_ID: 'teams-client', OTS_GOOGLE_CLIENT_ID: 'google-client', OTS_GOOGLE_DESKTOP_CLIENT_SECRET: 'test' },
    onChange() {}, onPosts: (items) => posts.push(...items), cards: () => [card],
    openBrowser: async (input) => {
      const url = new URL(input);
      authRequests.push(url.searchParams.get('client_id'));
      const reply = new URL(url.searchParams.get('redirect_uri'));
      reply.search = new URLSearchParams({ code: 'approved', state: url.searchParams.get('state') });
      assert.equal((await fetch(reply)).status, 200);
    },
    fetch: async (input, { method, body, headers }) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/token')) {
        assert.equal(body.get('grant_type'), 'authorization_code');
        return Response.json({ access_token: body.get('client_id'), refresh_token: 'persistent', expires_in: 3600 });
      }
      assert.ok(headers.Authorization?.startsWith('Bearer '));
      const endpoint = url.pathname;
      if (endpoint.endsWith('/userinfo')) return Response.json({ sub: 'google-student' });
      if (endpoint.endsWith('/me')) return Response.json({ id: 'microsoft-student' });
      if (endpoint.endsWith('/calendarList')) return Response.json({ items: [
        { id: 'personal-calendar', summary: 'Personal' },
        ...(createdCalendar ? [{ id: 'google-calendar', summary: 'OnTheSamePage' }] : []),
      ] });
      if (endpoint.endsWith('/calendar/v3/calendars') && method === 'POST') {
        assert.deepEqual(JSON.parse(body), { summary: 'OnTheSamePage' });
        createdCalendar = true;
        return Response.json({ id: 'google-calendar' });
      }
      if (endpoint.endsWith('/me/calendars')) return Response.json({ value: [{ id: 'outlook-calendar', name: 'OnTheSamePage', canEdit: true }] });
      if (endpoint.endsWith('/joinedTeams')) return Response.json({ value: [{ id: 'team', displayName: 'Course' }] });
      if (endpoint.endsWith('/channels')) return Response.json({ value: [{ id: 'classroom', displayName: 'General' }] });
      if (endpoint.endsWith('/messages')) return Response.json({ value: [{ id: 'post', messageType: 'message', body: { content: 'Hello.' } }] });
      if (endpoint.endsWith('/events') && method === 'GET') return Response.json({ value: [] });
      if (method === 'PATCH' && endpoint.includes('/events/')) {
        writes.push({ endpoint, data: JSON.parse(body) });
        return Response.json({});
      }
      if (endpoint.endsWith('/events') && method === 'POST') {
        writes.push({ endpoint, data: JSON.parse(body) });
        return Response.json({ id: 'saved-event' });
      }
      throw new Error(`Unexpected test endpoint ${endpoint}`);
    },
  };
  const service = createConnectorService(options);
  await service.load();
  for (const [id, selection] of [['google', 'google-calendar'], ['outlook', 'outlook-calendar']]) {
    assert.equal((await service.connectCalendar(id)).publishing, true);
    assert.equal(service.views().find((entry) => entry.id === id).selection[0].id, selection);
    await service.sync(id);
  }
  const [team] = await service.connect('teams');
  assert.equal(team.id, 'team');
  assert.equal((await service.select('teams', [team.id])).status, 'connected');
  await service.sync('teams');
  assert.equal(createdCalendar, true);
  assert.deepEqual(authRequests, ['google-client', 'outlook-client', 'teams-client']);
  assert.equal(writes.length, 2);
  assert.match(writes[0].data.description, /Submitted on Brightspace/);
  assert.match(writes[1].data.body.content, /Submitted on Brightspace/);
  assert.equal(posts[0].sourceKey, 'teams:team:classroom:post');

  checkTimes(writes[0].data, card.dueAt);
  checkTimes(writes[1].data, card.dueAt, true);

  // Recreate the saved signature from before events started at the deadline.
  const file = path.join(directory, 'connector-google.json');
  const saved = JSON.parse(await fs.readFile(file, 'utf8'));
  const entry = saved.events[card.id];
  entry.signature = digest(JSON.stringify([card.title, card.dueAt, card.course, card.url, sourceProgress(card)]));
  await fs.writeFile(file, JSON.stringify(saved));

  const restarted = createConnectorService(options);
  await restarted.load();
  assert.equal(restarted.views().find(({ id }) => id === 'outlook').selection[0].id, 'outlook-calendar');
  await restarted.sync('google');
  await restarted.sync('outlook');
  assert.equal(writes.length, 3);
  assert.ok(writes[2].endpoint.endsWith('/events/' + entry.id));
  checkTimes(writes[2].data, card.dueAt);
  await restarted.sync('google');
  assert.equal(writes.length, 3);
  await restarted.disconnect('teams');
  assert.equal(restarted.views().find(({ id }) => id === 'teams').status, 'ready');
});
