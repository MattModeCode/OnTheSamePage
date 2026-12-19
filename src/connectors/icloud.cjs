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
  const rooted = (url) => safeURL(url).href.replace(/\/?$/, '/');
  return {
    async choices() {
      const { client } = await account();
      return (await client.fetchCalendars()).filter((item) => item.components?.includes('VEVENT'))
        .map((item) => ({ id: rooted(item.url), name: String(item.displayName || 'Calendar') }));
    },
    async createCalendar() {
      const { client, credentials } = await account();
      const calendar = new URL(`onthesamepage-${digest(credentials.username.toLowerCase()).slice(0, 16)}/`, rooted(client.account.homeUrl));
      const body = '<?xml version="1.0" encoding="UTF-8"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>OnTheSamePage</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set></d:prop></d:set></c:mkcalendar>';
      const response = await request(calendar, { method: 'MKCALENDAR', body, headers: { Authorization: authorization(credentials), 'Content-Type': 'application/xml; charset=utf-8' } });
      if (!response.ok) {
        const existing = (await this.choices()).find(({ id }) => id === calendar.href);
        if (existing) return existing;
        throw new ConnectionError('Apple Calendar could not create a calendar. Choose an existing writable calendar.');
      }
      return { id: calendar.href, name: 'OnTheSamePage' };
    },
    async put(calendar, card) {
      const credentials = await load();
      if (!credentials) throw new ConnectionError('Connect Apple Calendar first.', { reconnect: true });
      const key = digest(card.id);
      const url = new URL(`${key}.ics`, safeURL(calendar));
      const access = authorization(credentials);
      const put = (precondition) => request(url, {
        method: 'PUT', headers: { Authorization: access, 'Content-Type': 'text/calendar; charset=utf-8', ...precondition },
        body: eventData(card, key),
      });
      let response = await put({ 'If-None-Match': '*' });
      if (response.status === 412) {
        const read = await request(url, { headers: { Authorization: access } });
        const etag = read.headers.get('etag');
        if (!read.ok || !etag || !(await read.text()).replace(/\r?\n[ \t]/g, '').split(/\r?\n/).includes(`UID:${key}@onthesamepage`)) {
          throw new ConnectionError('Apple Calendar could not confirm ownership of the existing event.');
        }
        response = await put({ 'If-Match': etag });
      }
      if (!response.ok) throw new ConnectionError('Apple Calendar rejected the change. Check that you can edit the selected calendar.', { status: response.status });
      return key;
    },
  };
}

module.exports = { appleAdapter, validCredentials, eventData, safeURL, appleFetch };
