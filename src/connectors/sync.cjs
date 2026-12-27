'use strict';

const { createHash } = require('node:crypto');
const { ConnectionError } = require('./oauth.cjs');
const { eventTimes } = require('../board/event-times.cjs');
const { sourceProgress } = require('../board/auto-done.cjs');
const { firstSentence } = require('../notices/text.cjs');

const encoded = encodeURIComponent;
const digest = (value) => createHash('sha256').update(value).digest('hex');
const EVENT_PROPERTY = 'String {47d5cdf5-80ab-4e40-9d2c-c22ee9cfdd11} Name OnTheSamePageCard';
const COURSE_PROPERTY = 'String {47d5cdf5-80ab-4e40-9d2c-c22ee9cfdd11} Name OnTheSamePageCourse';

function createApi(base, auth, fetch) {
  return async function request(path, { method = 'GET', body, allow = [] } = {}) {
    const url = new URL(path, base);
    if (url.origin !== new URL(base).origin || !url.pathname.startsWith(new URL(base).pathname) || url.username || url.password) {
      throw new ConnectionError('The provider returned an unexpected address.');
    }
    const send = (token) => fetch(url.href, {
      method, redirect: 'error', signal: AbortSignal.timeout(25_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    });
    const token = await auth.access();
    let response = await send(token);
    if (response.status === 401) response = await send(await auth.access({ rejected: token }));
    if (!response.ok && !allow.includes(response.status)) {
      const reconnect = response.status === 401 || response.status === 403;
      throw new ConnectionError(reconnect ? 'Check the permissions for this connection.' : 'Couldn’t reach the provider. We’ll try again.', { status: response.status, reconnect });
    }
    return { status: response.status, data: await response.json().catch(() => ({})) };
  };
}

async function list(request, path, key, limit = 100) {
  const items = [];
  const seen = new Set();
  for (let page = path; page && seen.size < limit && !seen.has(page);) {
    seen.add(page);
    const { data } = await request(page);
    if (!Array.isArray(data[key])) throw new ConnectionError('The provider returned an unexpected list.');
    items.push(...data[key]);
    const next = new URL(path, 'https://local.invalid');
    if (data.nextPageToken) next.searchParams.set('pageToken', data.nextPageToken);
    page = data['@odata.nextLink'] ?? (data.nextPageToken ? next.pathname.slice(1) + next.search : null);
  }
  return items;
}

function calendarAdapter(id, request) {
  const google = id === 'google';
  const eventsIn = (calendar) => `${google ? 'calendars' : 'me/calendars'}/${encoded(calendar)}/events`;
  const marked = (path, property, value) => `${path}?${new URLSearchParams({ $filter: `singleValueExtendedProperties/Any(ep: ep/id eq '${property}' and ep/value eq '${value}')`, $select: 'id' })}`;
  return {
    async choices() {
      const calendars = google
        ? await list(request, 'users/me/calendarList?minAccessRole=writer', 'items')
        : await list(request, 'me/calendars?$select=id,name,canEdit', 'value');
      return calendars.filter((entry) => entry.id && (google || entry.canEdit))
        .map((entry) => ({ id: entry.id, name: entry.summary || entry.name }));
    },
    // With a course, returns the calendar the app already made for it, if any. A mark, not the name, tells it from a
    // calendar the user made.
    async createCalendar(course) {
      const name = course?.name || 'OnTheSamePage';
      const mark = course && `Added by OnTheSamePage: ${course.key}`;
      if (course) {
        const existing = google
          ? (await list(request, 'users/me/calendarList?minAccessRole=writer', 'items')).find(({ description }) => description === mark)
          : (await request(marked('me/calendars', COURSE_PROPERTY, course.key))).data.value?.[0];
        if (existing) return { id: existing.id, name };
      }
      const create = (label, allow) => request(google ? 'calendars' : 'me/calendars', {
        method: 'POST', allow, body: google ? { summary: label, ...(course && { description: mark }) }
          : { name: label, ...(course && { singleValueExtendedProperties: [{ id: COURSE_PROPERTY, value: course.key }] }) },
      });
      let created = await create(name, course ? [409] : []);
      // Outlook refuses a second calendar with the same name.
      if (created.status === 409) created = await create(`${name} (OnTheSamePage)`);
      if (!created.data.id) throw new ConnectionError('The new calendar could not be found.');
      return { id: created.data.id, name };
    },
    // Removes only the event this app wrote for the ticket; one that is already gone is fine.
    async remove(calendar, cardId) {
      const key = digest(`${calendar}:${cardId}`);
      const path = eventsIn(calendar);
      const drop = (event) => request(`${path}/${encoded(event)}`, { method: 'DELETE', allow: [404, 410] });
      if (google) { await drop(key); return; }
      const { data } = await request(marked(path, EVENT_PROPERTY, key), { allow: [404] });
      for (const event of data.value || []) await drop(event.id);
    },
    async put(calendar, card, known) {
      const key = digest(`${calendar}:${card.id}`);
      const path = eventsIn(calendar);
      const notes = ['Added by OnTheSamePage.', card.course, sourceProgress(card), card.url].filter(Boolean).join('\n');
      const { start, end } = eventTimes(card.dueAt);
      if (google) {
        const fields = { summary: card.title, description: notes, start: { dateTime: start }, end: { dateTime: end } };
        const created = known ? { status: 409 } : await request(path, { method: 'POST', body: { ...fields, id: key }, allow: [409] });
        if (created.status === 409) {
          // An event that left this calendar earlier keeps its ID there as cancelled, so coming back restores it.
          const saved = await request(`${path}/${key}`, { method: 'PATCH', body: known ? fields : { ...fields, status: 'confirmed' }, allow: [404, 410] });
          if ([404, 410].includes(saved.status)) {
            if (!known) throw new ConnectionError('The calendar event is temporarily unavailable.');
            return this.put(calendar, card);
          }
        }
        return key;
      }
      const time = (value) => ({ dateTime: value.slice(0, -1), timeZone: 'UTC' });
      const fields = { subject: card.title, body: { contentType: 'text', content: notes }, start: time(start), end: time(end) };
      if (known) {
        const updated = await request(`${path}/${encoded(known)}`, { method: 'PATCH', body: fields, allow: [404] });
        if (updated.status !== 404) return known;
      }
      const { data: matches } = await request(marked(path, EVENT_PROPERTY, key));
      const existing = matches.value?.[0]?.id;
      if (existing) {
        await request(`${path}/${encoded(existing)}`, { method: 'PATCH', body: fields });
        return existing;
      }
      const { data } = await request(path, {
        method: 'POST', body: { ...fields, transactionId: key, singleValueExtendedProperties: [{ id: EVENT_PROPERTY, value: key }] },
      });
      if (!data.id) throw new ConnectionError('Outlook could not confirm the saved event.');
      return data.id;
    },
  };
}

const GRAPH_TEAMS_HOSTS = ['teams.microsoft.com', 'teams.cloud.microsoft'];
function isTeamsUrl(value) {
  try { const url = new URL(value); return url.protocol === 'https:' && GRAPH_TEAMS_HOSTS.includes(url.hostname) && !url.username && !url.password; }
  catch { return false; }
}

const plain = (value) => String(value || '').replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|amp|quot|lt|gt);/g,
  (entity) => ({ '&nbsp;': ' ', '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>' })[entity]).replace(/\s+/g, ' ').trim();

function teamsAdapter(request) {
  async function choices() {
    return (await list(request, 'me/joinedTeams?$select=id,displayName', 'value')).filter((team) => team.id)
      .map((team) => ({ id: team.id, name: team.displayName || 'Team' }));
  }
  return {
    choices,
    async posts(selected) {
      const posts = [];
      let denied = 0;
      let checked = 0;
      for (const team of (await choices()).filter(({ id }) => selected.includes(id))) {
        let channels;
        try { channels = await list(request, `teams/${encoded(team.id)}/channels?$select=id,displayName`, 'value'); }
        catch (error) { if (error.status === 403) { denied++; continue; } throw error; }
        for (const channel of channels.filter(({ id }) => id)) {
          const path = `teams/${encoded(team.id)}/channels/${encoded(channel.id)}/messages?$top=50`;
          let messages;
          try { messages = await list(request, path, 'value', 2); }
          catch (error) { if (error.status === 403) { denied++; continue; } throw error; }
          checked++;
          for (const message of messages) {
            if (!message.id || message.deletedDateTime || message.messageType !== 'message') continue;
            const text = plain(message.body?.content);
            if (!text) continue;
            posts.push({
              sourceKey: `teams:${team.id}:${channel.id}:${message.id}`, course: team.name,
              title: (plain(message.subject) || channel.displayName || 'Teams post').slice(0, 140),
              summary: firstSentence(text), postedAt: Number.isFinite(Date.parse(message.createdDateTime)) ? message.createdDateTime : null,
              url: isTeamsUrl(message.webUrl) ? message.webUrl : null,
            });
          }
        }
      }
      if (denied && !checked) throw new ConnectionError('Your school needs to approve access to Teams posts.', { reconnect: true, status: 403 });
      return posts;
    },
  };
}

module.exports = { createApi, calendarAdapter, teamsAdapter, isTeamsUrl, digest };
