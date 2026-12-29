'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createConnectorService } = require('../src/connectors/service.cjs');
const { digest } = require('../src/connectors/sync.cjs');
const { courseCodes } = require('../src/board/course.cjs');
const { eventTimes } = require('../src/board/event-times.cjs');
const { sourceProgress } = require('../src/board/auto-done.cjs');

const HOME = '/123/calendars/';
const USER = 'student@example.com';
const MAIN = `${HOME}onthesamepage-${digest(USER).slice(0, 16)}/`;
const COURSE = (key) => `${MAIN.slice(0, -1)}-${digest(key).slice(0, 16)}/`;
const ticket = (id, title, course, more = {}) => ({ id, title, course, source: 'avenue', status: 'todo', url: '', dueAt: `2026-12-0${(id.charCodeAt(0) % 9) + 1}T19:00:00.000Z`, ...more });
const signature = (card) => digest(JSON.stringify([card.title, eventTimes(card.dueAt), card.course, card.url, sourceProgress(card)]));

const diskFailure = () => { throw new Error('The disk is full.'); };

// An invented iCloud: calendars are created on the account's own host and listed on the general one, a UID may be in
// only one calendar of the account, and an event in a calendar that is gone cannot be written.
class Cloud {
  constructor(from) {
    this.calendars = structuredClone(from?.calendars || new Map());
    this.files = new Map(from?.files);
    this.cards = structuredClone(from?.cards || []);
    this.takenAddresses = new Set();
    this.requests = [];
    this.steps = 0;
    this.version = from?.version || 1;
  }
  // Counts each save and each request that touches a calendar, and breaks the chosen one before or after it takes effect.
  async step(work, failure) {
    const { at, when, kind } = this.fault || {};
    this.steps++;
    if (this.dead) throw new TypeError('The app is closed.');
    if (kind === 'disk') return failure === diskFailure && this.steps >= at ? failure() : work();
    if (this.steps !== at) return work();
    if (kind === 'closed') this.dead = true;
    if (when === 'after') await work();
    return failure(kind);
  }
  save = (file, value) => this.step(() => { this.files.set(file, value); }, diskFailure);
  fetch = async (input, options = {}) => {
    const url = new URL(input);
    assert.match(url.hostname, /^(p01-)?caldav\.icloud\.com$/);
    const method = options.method || 'GET';
    const xml = (body) => new Response(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${body}</d:multistatus>`, { status: 207, headers: { 'Content-Type': 'application/xml' } });
    const item = (href, props) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
    if (method === 'PROPFIND' && url.pathname === '/') return xml(item('/', '<d:current-user-principal><d:href>/123/principal/</d:href></d:current-user-principal>'));
    if (method === 'PROPFIND' && url.pathname === '/123/principal/') return xml(item('/123/principal/', `<c:calendar-home-set><d:href>https://p01-caldav.icloud.com:443${HOME}</d:href></c:calendar-home-set>`));
    if (url.pathname.startsWith('/.well-known/')) return new Response(null, { status: 404 });
    if (method === 'PROPFIND' && url.pathname !== HOME) return xml(item(url.pathname, ''));
    return this.step(() => {
      if (method === 'PROPFIND') {
        return xml([...this.calendars].map(([href, { name }]) => item(href, `<d:displayname>${name}</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>`)).join(''));
      }
      this.requests.push(`${method} ${url.pathname}`);
      return this.answer(method, url.pathname, options);
    }, (kind) => {
      if (typeof kind === 'number') return new Response(null, { status: kind });
      throw new TypeError('fetch failed');
    });
  };
  answer(method, pathname, { headers = {}, body }) {
    const reply = (status, etag) => new Response(null, { status, headers: etag ? { ETag: etag } : {} });
    if (method === 'MKCALENDAR') {
      if (this.calendars.has(pathname) || this.takenAddresses.has(pathname)) return reply(405);
      this.calendars.set(pathname, { name: body.match(/<d:displayname>(.*)<\/d:displayname>/)[1], events: new Map() });
      return reply(201);
    }
    const slash = pathname.lastIndexOf('/') + 1;
    const [folder, file] = [pathname.slice(0, slash), pathname.slice(slash)];
    const events = this.calendars.get(folder)?.events;
    if (!events) return reply(method === 'PUT' ? 409 : 404);
    const saved = events.get(file);
    if (method === 'PUT') {
      const uid = body.replace(/\r\n /g, '').match(/^UID:(.*)$/m)[1].trim();
      const elsewhere = [...this.calendars.values()].some((calendar) => [...calendar.events].some(([name, event]) => event.uid === uid && event !== saved && (calendar.events !== events || name !== file)));
      if (elsewhere || (headers['If-None-Match'] && saved) || (headers['If-Match'] && headers['If-Match'] !== saved?.etag)) return reply(412);
      events.set(file, { uid, body, etag: `"${this.version++}"` });
      return reply(201);
    }
    if (!saved) return reply(404);
    if (method === 'GET') return new Response(saved.body, { headers: { ETag: saved.etag } });
    assert.equal(method, 'DELETE');
    assert.ok(headers['If-Match'], 'an event is only removed as last read');
    if (headers['If-Match'] !== saved.etag) return reply(412);
    events.delete(file);
    return reply(204);
  }
  addForeign(folder, title, uid = `${title}@example.com`, file = `${title}.ics`) {
    this.calendars.get(folder).events.set(file, { uid, etag: `"${this.version++}"`, body: `BEGIN:VEVENT\r\nUID:${uid}\r\nSUMMARY:${title}\r\nEND:VEVENT` });
  }
  // title -> the calendars holding an event the app wrote for it
  placed() {
    const found = {};
    for (const [href, { events }] of this.calendars) {
      for (const { uid, body } of events.values()) if (uid.endsWith('@onthesamepage')) (found[body.match(/SUMMARY:(.*)/)[1].trim()] ??= []).push(href);
    }
    return found;
  }
  foreign() {
    return [...this.calendars].flatMap(([href, { events }]) => [...events.values()].filter(({ uid }) => !uid.endsWith('@onthesamepage')).map(({ uid, etag }) => [href, uid, etag]));
  }
  saved() { return JSON.parse(this.files.get('connector-icloud.json')); }
  async start(directory) {
    this.dead = false;
    for (const [file, value] of this.files) await fs.writeFile(path.join(directory, file), value);
    const service = createConnectorService({
      store: { directory, write: this.save, encryptionAvailable: async () => true },
      secureStorage: { encryptString: (value) => Buffer.from(value), decryptString: (value) => value.toString() },
      env: {}, onChange() {}, onPosts() {}, openBrowser() {}, cards: () => this.cards, fetch: this.fetch,
    });
    await service.load();
    return service;
  }
}

const CARDS = [ticket('a', 'Lab 1', 'CHEM 1E03'), ticket('b', 'Reading', 'chem1e03 C01', { source: 'manual' }), ticket('c', 'WebWork', 'MATH 1ZA3'), ticket('d', 'Form', '')];
const ON = { 'Lab 1': [COURSE('CHEM 1E03')], Reading: [COURSE('CHEM 1E03')], WebWork: [COURSE('MATH 1ZA3')], Form: [MAIN] };
const OFF = Object.fromEntries(Object.keys(ON).map((title) => [title, [MAIN]]));

// What version 0.8.1 saved: no switch, no calendar with each event, and the address the calendar was created at.
function oldAccount(cards = CARDS) {
  const cloud = new Cloud();
  cloud.cards = structuredClone(cards);
  cloud.calendars.set(MAIN, { name: 'OnTheSamePage', events: new Map() });
  cloud.calendars.set(`${HOME}personal/`, { name: 'CHEM 1E03', events: new Map() });
  const events = {};
  for (const card of cards) {
    const key = digest(card.id);
    cloud.calendars.get(MAIN).events.set(`${key}.ics`, { uid: `${key}@onthesamepage`, etag: `"${cloud.version++}"`, body: `BEGIN:VEVENT\r\nUID:${key}@onthesamepage\r\nSUMMARY:${card.title}\r\nEND:VEVENT` });
    events[card.id] = { id: key, signature: signature(card) };
  }
  cloud.addForeign(MAIN, 'Lab 1', 'another-computer');
  cloud.addForeign(`${HOME}personal/`, 'Study group');
  cloud.files.set('connector-icloud.bin', JSON.stringify({ username: USER, password: 'abcd-efgh-ijkl-mnop' }));
  cloud.files.set('connector-icloud.json', JSON.stringify({ account: USER, choices: [{ id: `https://p01-caldav.icloud.com${MAIN}`, name: 'OnTheSamePage' }], events }));
  return cloud;
}

async function temporary(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ots-course-calendars-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function switchedOn(directory, cards) {
  const cloud = oldAccount(cards);
  const service = await cloud.start(directory);
  await service.setByCourse('icloud', true);
  await service.sync('icloud');
  return { cloud, service };
}

test('a saved selection from before course calendars stays off and writes nothing again', async (t) => {
  const cloud = oldAccount();
  const service = await cloud.start(await temporary(t));
  assert.equal(service.views().find(({ id }) => id === 'icloud').byCourse, false);
  await service.sync('icloud');
  assert.deepEqual(cloud.requests, []);
  cloud.cards[0].title = 'Lab one';
  await service.sync('icloud');
  assert.deepEqual(cloud.placed(), { 'Lab one': [MAIN], Reading: [MAIN], WebWork: [MAIN], Form: [MAIN] });
});

test('the switch moves each course to its own calendar and back, and touches nothing else', async (t) => {
  const directory = await temporary(t);
  const before = oldAccount();
  const { cloud, service } = await switchedOn(directory);
  assert.deepEqual(cloud.placed(), ON);
  assert.deepEqual(cloud.foreign(), before.foreign());
  assert.deepEqual([...cloud.calendars.values()].map(({ name }) => name).sort(), ['CHEM 1E03', 'CHEM 1E03', 'MATH 1ZA3', 'OnTheSamePage']);

  const settled = cloud.requests.length;
  await service.sync('icloud');
  assert.equal(cloud.requests.length, settled, 'a settled board sends nothing');

  cloud.cards[2].course = 'CHEM 1E03';
  cloud.cards[0].course = '';
  await service.sync('icloud');
  assert.deepEqual(cloud.placed(), { ...ON, WebWork: [COURSE('CHEM 1E03')], 'Lab 1': [MAIN] });

  cloud.cards = structuredClone(CARDS);
  await service.setByCourse('icloud', false);
  await service.sync('icloud');
  assert.deepEqual(cloud.placed(), OFF);
  assert.equal(cloud.calendars.size, 4, 'no calendar is ever deleted');

  await service.setByCourse('icloud', true);
  await service.sync('icloud');
  assert.deepEqual(cloud.placed(), ON);
  assert.equal(cloud.calendars.size, 4, 'the same calendars are used again');
  assert.deepEqual(cloud.foreign(), before.foreign());
});

test('all 31 tickets move in two runs on their own', async (t) => {
  const cards = Array.from({ length: 31 }, (_, index) => ticket(String.fromCharCode(200 + index), `Ticket ${index}`, ['CHEM 1E03', 'MATH 1ZA3', 'PHYSICS 1D03'][index % 3]));
  const { cloud, service } = await switchedOn(await temporary(t), cards);
  const inMain = () => Object.values(cloud.placed()).flat().filter((href) => href === MAIN).length;
  assert.equal(inMain(), 1);
  await service.sync('icloud');
  assert.equal(inMain(), 0);
  assert.ok(Object.values(cloud.placed()).every((places) => places.length === 1));
  assert.equal(Object.keys(cloud.placed()).length, 31);
  assert.equal(cloud.calendars.size, 5);
});

// A refused creation moves on to the next address, so the number at its end does not matter here.
const address = (href) => href.replace(/-[2-5]\/$/, '/');
const everywhere = (cloud) => Object.fromEntries(Object.entries(cloud.placed()).map(([title, places]) => [title, places.map(address)]));
const scenarios = {
  'switching on': {
    start: oldAccount, change: (_cloud, service) => service.setByCourse('icloud', true), expected: ON,
    undo: (_cloud, service) => service.setByCourse('icloud', false), undone: OFF,
  },
  'switching off': {
    change: (_cloud, service) => service.setByCourse('icloud', false), expected: OFF,
    undo: (_cloud, service) => service.setByCourse('icloud', true), undone: ON,
  },
  'a new course': {
    change: (cloud) => { cloud.cards[2].course = 'CHEM 1E03'; cloud.cards[3].course = 'ECON 1B03'; },
    expected: { ...ON, WebWork: [COURSE('CHEM 1E03')], Form: [COURSE('ECON 1B03')] },
    undo: (cloud) => { cloud.cards = structuredClone(CARDS); }, undone: ON,
  },
  'a deleted course calendar': { change: (cloud) => deleted(cloud, COURSE('CHEM 1E03'), 1), expected: ON },
  'a deleted main calendar': { change: (cloud) => deleted(cloud, MAIN, 3), expected: ON },
};
function deleted(cloud, calendar, card) {
  if (cloud.cards[card].url) return;
  cloud.calendars.delete(calendar);
  cloud.cards[card].url = 'https://example.com/new';
}

// How a run is cut short: the app closes, the disk stays full, one request or save fails, or the provider answers with an error. The
// next run is in the same app or a new one, and either finishes the change or takes it back.
const INTERRUPTIONS = [['closed', true], ['disk', true, ['before']], ['offline', true], ['offline', false], [500, false], [429, false, ['before']], [403, false, ['before']]];

for (const [name, { change, start, expected, undo, undone }] of Object.entries(scenarios)) {
  test(`${name} ends with one copy of each event wherever it is interrupted`, async (t) => {
    const directory = await temporary(t);
    const base = start ? start() : (await switchedOn(directory)).cloud;
    let runs = 0;
    for (const [kind, restart, times = ['before', 'after']] of INTERRUPTIONS) {
      for (const when of times) {
        for (const back of undo && typeof kind === 'string' ? [false, true] : [false]) {
          for (let at = 1, interrupted = true; interrupted; at++, runs++) {
            const label = `${kind} ${when} step ${at}${restart ? ', restarted' : ''}${back ? ', taken back' : ''}`;
            const cloud = new Cloud(base);
            let service = await cloud.start(directory);
            cloud.fault = { at, when, kind };
            try { await change(cloud, service); await service.sync('icloud'); } catch { /* the interruption */ }
            interrupted = cloud.steps >= at;
            if (undo) for (const title of Object.keys(expected)) assert.ok(cloud.placed()[title]?.length, `${label}: "${title}" is never without an event`);
            cloud.fault = null;
            if (restart) service = await cloud.start(directory);
            await (back ? undo : change)(cloud, service);
            await service.sync('icloud');
            // Events that were in a deleted calendar and come earlier on the board follow in the next run.
            if (!undo) await service.sync('icloud');
            assert.deepEqual(everywhere(cloud), back ? undone : expected, label);
            assert.deepEqual(cloud.foreign(), base.foreign().filter(([href]) => name !== 'a deleted main calendar' || href !== MAIN), label);
            const calendars = [...cloud.calendars.keys()].map(address);
            assert.equal(new Set(calendars).size, calendars.length, `${label}: one calendar for each course`);
          }
        }
      }
    }
    assert.ok(runs > 80, `${runs} interruptions tried`);
  });
}

test('a deleted calendar whose address stays taken gets another address', async (t) => {
  const { cloud, service } = await switchedOn(await temporary(t));
  const gone = COURSE('CHEM 1E03');
  cloud.calendars.delete(gone);
  cloud.takenAddresses.add(gone);
  cloud.cards[1].title = 'Reading two';
  await service.sync('icloud');
  await service.sync('icloud');
  const next = gone.replace(/\/$/, '-2/');
  assert.deepEqual(cloud.placed(), { 'Lab 1': [next], 'Reading two': [next], WebWork: ON.WebWork, Form: ON.Form });
});

test('one refused event does not hold up other courses, and a rate limit stops the run', async (t) => {
  const directory = await temporary(t);
  const cloud = oldAccount();
  const service = await cloud.start(directory);
  const taken = COURSE('MATH 1ZA3');
  cloud.calendars.set(taken, { name: 'MATH 1ZA3', events: new Map() });
  const file = `${digest(`${taken}:c`)}.ics`;
  cloud.addForeign(taken, 'Not ours', 'personal', file);
  await service.setByCourse('icloud', true);
  await assert.rejects(service.sync('icloud'), /confirm ownership/);
  assert.deepEqual(cloud.placed(), { ...ON, WebWork: [MAIN] });
  assert.equal(cloud.calendars.get(taken).events.get(file).uid, 'personal');

  const limited = oldAccount();
  const other = await limited.start(directory);
  await other.setByCourse('icloud', true);
  const answer = limited.answer;
  limited.answer = (method, ...rest) => method === 'PUT' ? new Response(null, { status: 429 }) : answer.call(limited, method, ...rest);
  await assert.rejects(other.sync('icloud'), { status: 429 });
  assert.equal(limited.requests.filter((request) => request.startsWith('PUT')).length, 1);
  assert.deepEqual(limited.placed(), OFF);
});

test('an event that was replaced by another at the same address is not removed', async (t) => {
  const cloud = oldAccount();
  const service = await cloud.start(await temporary(t));
  cloud.addForeign(MAIN, 'Mine now', 'personal', `${digest('c')}.ics`);
  await service.setByCourse('icloud', true);
  await service.sync('icloud');
  assert.deepEqual(cloud.placed(), ON);
  assert.ok(cloud.foreign().some(([href, uid]) => href === MAIN && uid === 'personal'));
});

test('the switch and two runs at once still make one calendar and one event each', async (t) => {
  const cloud = oldAccount();
  const service = await cloud.start(await temporary(t));
  await Promise.all([service.sync('icloud'), service.setByCourse('icloud', true), service.sync('icloud'), service.sync('icloud')]);
  assert.deepEqual(cloud.placed(), ON);
  assert.equal(cloud.calendars.size, 4);
});

test('choosing the same or another calendar keeps course calendars, and needs a calendar first', async (t) => {
  const { cloud, service } = await switchedOn(await temporary(t));
  const choices = await service.choices('icloud');
  await service.select('icloud', [choices.find(({ name }) => name === 'OnTheSamePage').id]);
  await service.sync('icloud');
  assert.deepEqual(cloud.placed(), ON);
  const view = await service.select('icloud', [`https://caldav.icloud.com${HOME}personal/`]);
  assert.equal(view.byCourse, true);
  await service.sync('icloud').catch(() => {});
  assert.deepEqual({ ...cloud.placed(), Form: null }, { ...ON, Form: null });
  cloud.fault = { at: 0, kind: 'disk' };
  await assert.rejects(service.setByCourse('icloud', false), /disk is full/);
  cloud.fault = null;
  assert.equal(service.views().find(({ id }) => id === 'icloud').byCourse, true, 'a switch that was not saved does not count');
  await service.disconnect('icloud');
  await assert.rejects(service.setByCourse('icloud', true), /Choose a calendar first/);
});

// Google and Outlook: one invented API each, behind the same service.
function inventedApi(id) {
  const google = id === 'google';
  const calendars = new Map();
  let next = 0;
  const add = (name, mark) => { calendars.set(`${id}-${++next}`, { name, mark, events: new Map() }); return `${id}-${next}`; };
  const json = (value, status = 200) => Response.json(value, { status });
  const property = (url) => url.searchParams.get('$filter')?.match(/ep\/value eq '(.*)'\)$/)[1];
  const fetch = async (input, { method, body }) => {
    const url = new URL(input);
    const data = body && JSON.parse(body);
    const [, calendarId, eventId] = decodeURIComponent(url.pathname).match(/calendars\/([^/]+)\/events(?:\/(.+))?$/) || [];
    if (!calendarId) {
      if (method === 'POST') {
        const name = data.summary || data.name;
        if (!google && [...calendars.values()].some((calendar) => calendar.name === name)) return json({}, 409);
        return json({ id: add(name, data.description || data.singleValueExtendedProperties?.[0].value) });
      }
      const wanted = property(url);
      const listed = [...calendars].filter(([, { mark }]) => !wanted || mark === wanted);
      return json(google ? { items: listed.map(([key, { name, mark }]) => ({ id: key, summary: name, description: mark })) }
        : { value: listed.map(([key, { name }]) => ({ id: key, name, canEdit: true })) });
    }
    const events = calendars.get(calendarId)?.events;
    if (!events) return json({}, 404);
    if (method === 'GET') return json({ value: [...events].filter(([, { mark }]) => mark === property(url)).map(([key]) => ({ id: key })) });
    if (method === 'POST') {
      const key = google ? data.id : `event-${++next}`;
      // Google keeps the ID of an event that was deleted.
      if (events.has(key)) return json({}, 409);
      events.set(key, { ...data, title: data.summary || data.subject, mark: data.singleValueExtendedProperties?.[0].value });
      return json({ id: key });
    }
    const event = events.get(eventId);
    if (!event) return json({}, 404);
    if (method === 'PATCH') { events.set(eventId, { ...event, ...data }); return json({}); }
    if (event.status === 'cancelled') return json({}, 410);
    if (google) event.status = 'cancelled'; else events.delete(eventId);
    return new Response(null, { status: 204 });
  };
  const placed = () => {
    const found = {};
    for (const [key, { events }] of calendars) for (const event of events.values()) if (event.status !== 'cancelled') (found[event.title] ??= []).push(key);
    return found;
  };
  return { calendars, add, fetch, placed };
}

for (const id of ['google', 'outlook']) {
  test(`${id} keeps one marked calendar for each course and moves events between them`, async (t) => {
    const directory = await temporary(t);
    const api = inventedApi(id);
    const main = api.add('OnTheSamePage');
    const personal = api.add('CHEM 1E03');
    api.calendars.get(personal).events.set('mine', { title: 'Study group' });
    let cards = structuredClone(CARDS);
    await fs.writeFile(path.join(directory, `connector-${id}.bin`), JSON.stringify({ access: 'token', refresh: 'token', expiresAt: Date.now() + 3_600_000 }));
    await fs.writeFile(path.join(directory, `connector-${id}.json`), JSON.stringify({ account: 'student', choices: [{ id: main, name: 'OnTheSamePage' }], events: {} }));
    const start = async () => {
      const service = createConnectorService({
        store: { directory, write: (file, value) => fs.writeFile(path.join(directory, file), value), encryptionAvailable: async () => true },
        secureStorage: { encryptString: (value) => Buffer.from(value), decryptString: (value) => value.toString() },
        env: { OTS_MICROSOFT_CLIENT_ID: 'client', OTS_GOOGLE_CLIENT_ID: 'client', OTS_GOOGLE_DESKTOP_CLIENT_SECRET: 'test' },
        onChange() {}, onPosts() {}, openBrowser() {}, cards: () => cards, fetch: api.fetch,
      });
      await service.load();
      return service;
    };
    const service = await start();
    await service.sync(id);
    const off = { 'Study group': [personal], 'Lab 1': [main], Reading: [main], WebWork: [main], Form: [main] };
    assert.deepEqual(api.placed(), off);
    await service.setByCourse(id, true);
    await service.sync(id);
    const calendarOf = (key) => [...api.calendars].filter(([, { mark }]) => mark?.endsWith(key)).map(([calendar]) => calendar);
    const on = () => ({ ...off, 'Lab 1': calendarOf('CHEM 1E03'), Reading: calendarOf('CHEM 1E03'), WebWork: calendarOf('MATH 1ZA3') });
    assert.deepEqual(api.placed(), on());
    assert.equal(api.calendars.size, 4);

    // The answer to creating a calendar was lost: the next run finds it by its mark.
    const file = path.join(directory, `connector-${id}.json`);
    const { calendars, ...saved } = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.deepEqual(Object.keys(calendars).sort(), ['CHEM 1E03', 'MATH 1ZA3']);
    await fs.writeFile(file, JSON.stringify(saved));
    const restarted = await start();
    await restarted.sync(id);
    assert.equal(api.calendars.size, 4);

    api.calendars.delete(calendarOf('CHEM 1E03')[0]);
    cards[0].url = 'https://example.com/new';
    await restarted.sync(id);
    await restarted.sync(id);
    assert.deepEqual(api.placed(), on());

    cards = structuredClone(CARDS);
    await restarted.setByCourse(id, false);
    await restarted.sync(id);
    assert.deepEqual(api.placed(), off, 'events come back to the calendar they left');
    await restarted.setByCourse(id, true);
    await restarted.sync(id);
    assert.deepEqual(api.placed(), on());
    assert.equal(api.calendars.size, 4);
  });
}

test('every spelling of a course shares one calendar', () => {
  const site = (course) => ({ course, source: 'avenue' });
  const typed = (course) => ({ course, source: 'manual' });
  for (const [name, cards, saved, expected] of [
    ['spacing and case', ['CHEM 1E03', 'chem 1e03', 'Chem1E03', 'CHEM-1E03', ' chem_1e03 '].map(typed), [], Array(5).fill('CHEM 1E03')],
    ['sections and titles', ['CHEM 1E03 C01', 'chem1e03c01', 'CHEM 1E03: General Chemistry', 'Fall 2026 CHEM 1E03 L02'].map(site), [], Array(4).fill('CHEM 1E03')],
    ['physics', [site('PHYSICS 1D03'), typed('phys 1d03'), { course: 'PHYS 1D03', source: 'loncapa' }], [], Array(3).fill('PHYS 1D03')],
    ['a short form', [site('ENGINEER 1P13'), typed('ENG 1P13'), typed('eng1p13')], [], Array(3).fill('ENGINEER 1P13')],
    ['a two-term course', [site('ENGINEER 1P13A'), site('ENGINEER 1P13B'), typed('ENG 1P13')], [], Array(3).fill('ENGINEER 1P13')],
    ['a two-term course with a long name', [site('PHYSICS 1D03A'), { course: 'PHYS 1D03', source: 'loncapa' }], [], Array(2).fill('PHYS 1D03')],
    ['a calendar made for the short form', [typed('ENG 1P13'), site('ENGINEER 1P13')], ['ENG 1P13'], Array(2).fill('ENG 1P13')],
    ['two real courses', [site('CHEM 2A03'), site('CHEMBIO 2A03')], ['CHEMBIO 2A03'], ['CHEM 2A03', 'CHEMBIO 2A03']],
    ['a number alone', [site('CHEM 1E03'), typed('1E03'), typed('1e03a')], [], Array(3).fill('CHEM 1E03')],
    ['no single code', ['', undefined, 'Math', 'Physics', 'Writing', 'MATH 1A03/1ZA3', 'CHEM 1E03 and MATH 1ZA3', '<b>&"', 'x'.repeat(60)].map(typed), [], Array(9).fill(null)],
  ]) {
    const codeOf = courseCodes(cards, saved);
    assert.deepEqual(cards.map((card) => codeOf(card)?.key ?? null), expected, name);
    assert.ok(cards.every((card) => !codeOf(card) || /^[A-Z]{2,12} [0-9][A-Z][A-Z0-9][0-9]$/.test(codeOf(card).name)), `${name}: plain names`);
  }
  assert.equal(courseCodes([site('PHYSICS 1D03'), typed('phys 1d03')])(typed('phys 1d03')).name, 'PHYSICS 1D03');
});
