'use strict';

const { digest } = require('./sync.cjs');
const { ConnectionError } = require('./oauth.cjs');
const { eventTimes } = require('../board/event-times.cjs');
const { sourceProgress } = require('../board/auto-done.cjs');

const SERVER = 'https://caldav.icloud.com';
const APP_PASSWORD = /^[a-z]{4}(?:-[a-z]{4}){3}$/i;

function validCredentials(value) {
  const username = typeof value?.username === 'string' ? value.username.trim() : '';
  const password = typeof value?.password === 'string' ? value.password.trim() : '';
  if (!/^[^\s:@]+@[^\s:@]+$/.test(username) || username.length > 254 || !APP_PASSWORD.test(password)) {
    throw new ConnectionError('Enter your Apple Account email and an app-specific password.');
  }
  return { username, password };
}

function safeURL(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !/^(?:p\d+-)?caldav\.icloud\.com$/i.test(url.hostname)
      || url.username || url.password || url.port) throw new ConnectionError('Apple Calendar returned an unexpected address.');
  return url;
}

// iCloud creates a calendar on the account's own host and lists it on the general one, which serves it too. Only that
// form is kept, so one calendar never looks like two.
const calendarId = (url) => new URL(safeURL(url).pathname.replace(/\/?$/, '/'), SERVER).href;

async function appleFetch(fetch, input, options = {}) {
  let url = safeURL(input);
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await fetch(url.href, { ...options, redirect: 'manual', signal: AbortSignal.timeout(25_000) });
    if (response.status === 401) throw new ConnectionError('Reconnect Apple Calendar with an active app-specific password.', { reconnect: true, status: 401 });
    if (![301, 302, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location) break;
    url = safeURL(new URL(location, url));
  }
  throw new ConnectionError('Apple Calendar did not finish opening the calendar.');
}

const escapeText = (value) => String(value).replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/[;,]/g, '\\$&');
const date = (value) => new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
function fold(line) {
  let count = 0;
  let output = '';
  for (const char of line) {
    const bytes = Buffer.byteLength(char);
    if (count + bytes > 75) { output += '\r\n '; count = 1; }
    output += char;
    count += bytes;
  }
  return output;
}

function eventData(card, key) {
  const { start, end } = eventTimes(card.dueAt);
  const description = ['Added by OnTheSamePage.', card.course, sourceProgress(card), card.url].filter(Boolean).join('\n');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//OnTheSamePage//Course Calendar//EN',
    'BEGIN:VEVENT', `UID:${key}@onthesamepage`, `DTSTAMP:${date(Date.now())}`,
    `DTSTART:${date(start)}`, `DTEND:${date(end)}`,
    `SUMMARY:${escapeText(card.title)}`, `DESCRIPTION:${escapeText(description)}`,
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n');
}

function appleAdapter(fetch, load, Client) {
  const request = (url, options) => appleFetch(fetch, url, options);
  const authorization = (credentials) => `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}`;
  async function account() {
    const credentials = await load();
    if (!credentials) throw new ConnectionError('Connect Apple Calendar first.', { reconnect: true });
    const DAVClient = Client || require('tsdav').DAVClient;
    const client = new DAVClient({
      serverUrl: SERVER, credentials, authMethod: 'Basic', defaultAccountType: 'caldav', fetch: request,
    });
    await client.login();
    return { client, credentials };
  }
  // iCloud refuses an event whose UID is already in another calendar of the account, so a course calendar's copy has its
  // own. Every other calendar keeps the UID its events were first written with.
  const keyFor = (calendar, cardId) => digest(/\/onthesamepage-[0-9a-f]{16}-[^/]+\/$/.test(calendar) ? `${new URL(calendar).pathname}:${cardId}` : cardId);
  async function eventAt(calendar, cardId) {
    const credentials = await load();
    if (!credentials) throw new ConnectionError('Connect Apple Calendar first.', { reconnect: true });
    const key = keyFor(calendar, cardId);
    const url = new URL(`${key}.ics`, safeURL(calendar));
    const access = authorization(credentials);
    const read = async () => {
      const response = await request(url, { headers: { Authorization: access } });
      const lines = (await response.text()).replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
      return { status: response.status, ok: response.ok, etag: response.headers.get('etag'), ours: lines.includes(`UID:${key}@onthesamepage`) };
    };
    return { key, url, access, read };
  }
  return {
    async choices() {
      const { client } = await account();
      return (await client.fetchCalendars()).filter((item) => item.components?.includes('VEVENT'))
        .map((item) => ({ id: calendarId(item.url), name: String(item.displayName || 'Calendar') }));
    },
    // Returns the calendar the app already made for this course (or, with no course, for everything), if any. Its
    // address, not its name, tells it from one the user made. The address is the same on every run, so two runs or a
    // retry end with one calendar.
    async createCalendar(course) {
      const { client, credentials } = await account();
      const name = course?.name || 'OnTheSamePage';
      const base = `onthesamepage-${digest(credentials.username.toLowerCase()).slice(0, 16)}${course ? `-${digest(course.key).slice(0, 16)}` : ''}`;
      // The later addresses are for when the server keeps a deleted calendar's address taken.
      const home = safeURL(client.account.homeUrl).href.replace(/\/?$/, '/');
      const addresses = ['', '-2', '-3', '-4', '-5'].map((suffix) => `${home}${base}${suffix}/`);
      const find = async () => (await this.choices()).find(({ id }) => addresses.map(calendarId).includes(id));
      const existing = await find();
      if (existing) return existing;
      const body = `<?xml version="1.0" encoding="UTF-8"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>${name}</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>`;
      let status;
      for (const address of addresses) {
        const response = await request(address, { method: 'MKCALENDAR', body, headers: { Authorization: authorization(credentials), 'Content-Type': 'application/xml; charset=utf-8' } });
        if (response.ok) return { id: calendarId(address), name };
        status = response.status;
        if (status === 429 || status >= 500) break;
        const made = await find();
        if (made) return made;
      }
      throw new ConnectionError(course ? `Apple Calendar could not create a calendar for ${name}.`
        : 'Apple Calendar could not create a calendar. Choose an existing writable calendar.', { status });
    },
    // Removes only the event this app wrote for the ticket, and only as last read; one that is already gone is fine.
    async remove(calendar, cardId) {
      const { url, access, read } = await eventAt(calendar, cardId);
      const saved = await read();
      if ([404, 410].includes(saved.status)) return;
      if (!saved.ok) throw new ConnectionError('Apple Calendar could not open an event to move it.', { status: saved.status });
      if (!saved.ours) return;
      const response = await request(url, { method: 'DELETE', headers: { Authorization: access, 'If-Match': saved.etag } });
      if (!response.ok && ![404, 410].includes(response.status)) throw new ConnectionError('Apple Calendar could not remove an event from its old calendar.', { status: response.status });
    },
    async put(calendar, card) {
      const { key, url, access, read } = await eventAt(calendar, card.id);
      const put = (precondition) => request(url, {
        method: 'PUT', headers: { Authorization: access, 'Content-Type': 'text/calendar; charset=utf-8', ...precondition },
        body: eventData(card, key),
      });
      let response = await put({ 'If-None-Match': '*' });
      if (response.status === 412) {
        const saved = await read();
        if (!saved.ok || !saved.etag || !saved.ours) {
          throw new ConnectionError('Apple Calendar could not confirm ownership of the existing event.', { status: 412 });
        }
        response = await put({ 'If-Match': saved.etag });
      }
      if (!response.ok) throw new ConnectionError('Apple Calendar rejected the change. Check that you can edit the selected calendar.', { status: response.status });
      return key;
    },
  };
}

module.exports = { appleAdapter, validCredentials, eventData, safeURL, appleFetch, calendarId };
