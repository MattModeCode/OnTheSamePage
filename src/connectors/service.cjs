'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createOAuth, ConnectionError } = require('./oauth.cjs');
const { credentialFile } = require('./vault.cjs');
const { providers } = require('./providers.cjs');
const { createApi, calendarAdapter, teamsAdapter, digest } = require('./sync.cjs');
const { appleAdapter, validCredentials, calendarId } = require('./icloud.cjs');
const { eventTimes } = require('../board/event-times.cjs');
const { sourceProgress } = require('../board/auto-done.cjs');
const { courseCodes } = require('../board/course.cjs');

const APP_CALENDAR = 'OnTheSamePage';
// The provider turned down this one change, so the others can still go through. Anything else would stop them all.
const refused = ({ status, reconnect }) => status >= 400 && status < 500 && status !== 429 && !reconnect;

function createConnectorService({ store, secureStorage, fetch, openBrowser, env, onChange, onPosts, cards }) {
  const definitions = { ...providers(env), icloud: { name: 'Apple Calendar · iCloud', clientId: true } };
  const connections = new Map();

  for (const [id, definition] of Object.entries(definitions)) {
    let chain = Promise.resolve();
    let signIn;
    let selection = null;
    let account = null;
    let requiresSignIn = false;
    let status = definition.clientId ? 'ready' : 'unavailable';
    const vault = credentialFile(store, secureStorage, `connector-${id}.bin`);
    const preferences = `connector-${id}.json`;
    const read = async (file) => fs.readFile(path.join(store.directory, file)).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const { load: loadGrant, save: saveGrant } = vault;

    const auth = createOAuth(definition, { fetch, openBrowser, load: loadGrant, save: saveGrant });
    const apple = id === 'icloud';
    const request = createApi(definition.base, auth, fetch);
    const adapter = apple ? appleAdapter(fetch, loadGrant) : id === 'teams' ? teamsAdapter(request) : calendarAdapter(id, request);
    async function accountId() {
      if (apple) return (await loadGrant()).username.toLowerCase();
      if (id !== 'google') {
        const { data } = await request('me?$select=id');
        if (typeof data.id === 'string' && data.id) return data.id;
      } else {
        const token = await auth.access();
        const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
          redirect: 'error', signal: AbortSignal.timeout(20_000), headers: { Authorization: `Bearer ${token}` },
        });
        if (response.ok) {
          const identity = await response.json();
          if (typeof identity.sub === 'string' && identity.sub) return identity.sub;
        }
      }
      throw new ConnectionError('The provider could not confirm the connected account.', { reconnect: true });
    }
    const serial = (task) => {
      const result = chain.then(task);
      chain = result.catch(() => {});
      return result;
    };
    const update = (next, signInRequired = false) => {
      if (status === next && requiresSignIn === signInRequired) return;
      status = next;
      requiresSignIn = signInRequired;
      onChange();
    };
    const needsAttention = (error) => update('needs-you', Boolean(error.reconnect && error.status !== 403));
    const view = () => ({ id, name: definition.name, status, requiresSignIn, selection: selection?.choices || [], byCourse: Boolean(selection?.byCourse) });
    const configured = () => {
      if (!definition.clientId) throw new ConnectionError(`${definition.name} is unavailable in this build.`);
    };
    const save = () => store.write(preferences, JSON.stringify(selection));
    const appCalendar = async (choices) => choices.find(({ name }) => name === APP_CALENDAR) || adapter.createCalendar();

    // selection.events[card.id] = { id, signature, calendar, copies }: the event, the calendar it is in, and every other
    // calendar that may hold a copy the app wrote. `copies` is saved before each step of a move, so a run cut short
    // anywhere leaves enough for the next one to end with exactly one event.
    async function write(card, calendar, signature) {
      const entry = selection.events[card.id] ??= {};
      if (entry.calendar !== calendar) {
        entry.copies = [...new Set([...(entry.copies || []), calendar])];
        await save();
      }
      const eventId = await adapter.put(calendar, card, entry.calendar === calendar ? entry.id : undefined);
      const copies = [...(entry.copies || []), entry.calendar].filter((other) => other && other !== calendar);
      selection.events[card.id] = { id: eventId, signature, calendar, ...(copies.length && { copies }) };
      await save();
    }

    const exists = async (calendar) => (await adapter.choices()).some((choice) => choice.id === calendar);

    async function removeCopies(cardId) {
      const entry = selection.events[cardId];
      if (!entry.copies?.length) return;
      // Nothing is removed before the event's new place is on disk, even if saving it failed a moment ago.
      await save();
      for (const calendar of entry.copies) {
        try { await adapter.remove(calendar, cardId); }
        catch (error) { if (!refused(error) || await exists(calendar)) throw error; }
        entry.copies = entry.copies.filter((other) => other !== calendar);
        await save();
      }
    }

    // A calendar the user deleted took its events along, so each of them is written again.
    function forget(calendar) {
      for (const [key, made] of Object.entries(selection.calendars || {})) if (made === calendar) delete selection.calendars[key];
      for (const [cardId, entry] of Object.entries(selection.events)) {
        const copies = (entry.copies || []).filter((other) => other !== calendar);
        selection.events[cardId] = { ...(entry.calendar !== calendar && entry), copies };
      }
    }

    async function publishDeadlines() {
      const all = cards();
      const codeOf = selection.byCourse ? courseCodes(all, Object.keys(selection.calendars || {})) : () => null;
      const calendarOf = (course) => course ? selection.calendars?.[course.key] : selection.choices[0].id;
      const made = new Set();
      const blocked = new Set();
      let problem;

      async function publish(card, course, signature) {
        if (!calendarOf(course)) {
          const { id: calendar } = await adapter.createCalendar(course);
          selection.calendars = { ...selection.calendars, [course.key]: calendar };
          made.add(calendar);
          await save();
        }
        const calendar = calendarOf(course);
        try { await write(card, calendar, signature); }
        catch (error) {
          // A calendar made a moment ago may not be listed yet, so only an older one can count as deleted.
          if (!error.status || error.status === 429 || error.reconnect || made.has(calendar) || await exists(calendar)) throw error;
          if (!course) {
            // Only the app's own calendar is replaced; the user picks another in place of their own.
            if (selection.choices[0].name !== APP_CALENDAR) throw error;
            const replacement = await appCalendar(await adapter.choices());
            forget(calendar);
            selection.choices = [replacement];
            made.add(replacement.id);
          } else forget(calendar);
          await save();
          await publish(card, course, signature);
        }
      }

      const valid = all.filter((card) => card.dueAt && card.status !== 'archived').sort((a, b) => a.dueAt.localeCompare(b.dueAt));
      let remaining = 30;
      for (const card of valid) {
        const course = codeOf(card);
        // Include the published interval so older events are corrected once, using their stored IDs.
        const signature = digest(JSON.stringify([card.title, eventTimes(card.dueAt), card.course, card.url, sourceProgress(card)]));
        const entry = selection.events[card.id];
        if (entry?.signature === signature && entry.calendar === calendarOf(course)) continue;
        if (blocked.has(course?.key)) continue;
        if (!remaining--) break;
        try { await publish(card, course, signature); }
        catch (error) {
          problem ??= error;
          if (!refused(error)) break;
          blocked.add(course?.key);
          continue;
        }
        // The deadline is in place; a copy that cannot be removed yet must not hold up the next one.
        await removeCopies(card.id).catch((error) => { problem ??= error; });
      }
      // Copies left by an earlier run, also of tickets that are off the board by now.
      for (const cardId of Object.keys(selection.events)) {
        try { await removeCopies(cardId); }
        catch (error) {
          problem ??= error;
          if (!refused(error)) break;
        }
      }
      if (problem) throw problem;
    }

    connections.set(id, {
      view,
      async load() {
        if (!definition.clientId) return;
        selection = JSON.parse((await read(preferences))?.toString() || 'null');
        account = selection?.account || null;
        if (apple && selection) selection.choices = selection.choices.map((choice) => ({ ...choice, id: calendarId(choice.id) }));
        // Before course calendars, every event was in the chosen calendar and that was not saved with it.
        for (const entry of Object.values(selection?.events || {})) if (entry.id) entry.calendar ??= selection.choices[0]?.id;
        if (await vault.exists()) update('connected');
      },
      connect: (credentials) => serial(async () => {
        configured();
        if (apple) {
          const previous = await loadGrant();
          await saveGrant(validCredentials(credentials));
          try { await adapter.choices(); }
          catch (error) { await saveGrant(previous); throw error; }
        } else {
          signIn = new AbortController();
          try { await auth.connect(signIn.signal); }
          finally { signIn = null; }
        }
        try {
          account = await accountId();
          if (selection?.account !== account) {
            selection = null;
            await store.write(preferences, 'null');
          }
          const choices = await adapter.choices();
          update('connected');
          return choices;
        } catch (error) {
          needsAttention(error);
          throw error;
        }
      }),
      cancel: () => signIn?.abort(),
      choices: () => serial(async () => {
        configured();
        try { return await adapter.choices(); }
        catch (error) { if (error.reconnect) needsAttention(error); throw error; }
      }),
      select: (values) => serial(async () => {
        if (!Array.isArray(values) || values.some((value) => typeof value !== 'string') || values.length > 100) {
          throw new ConnectionError('Choose an available destination.');
        }
        const requested = [...new Set(values)];
        const choices = await adapter.choices();
        const selected = requested.map((value) => choices.find((choice) => choice.id === value));
        if (id !== 'teams' && requested.length !== 1) throw new ConnectionError('Choose one calendar.');
        if (selected.some((value) => !value) && (id === 'teams' || requested[0] !== 'new-calendar')) {
          throw new ConnectionError('Choose an available destination.');
        }
        const destination = selected[0] || (id === 'teams' ? null : await appCalendar(choices));
        const current = id === 'teams' ? selected : [destination];
        const previous = selection?.choices?.[0]?.id;
        const events = {};
        for (const [cardId, entry] of Object.entries(selection?.events || {})) {
          // Events in the previous calendar stay there and are written again in the new one. Course calendars are unaffected.
          if (entry.calendar !== previous || previous === destination?.id) events[cardId] = entry;
          else if (entry.copies) events[cardId] = { copies: entry.copies };
        }
        selection = { ...selection, account: account ?? await accountId(), choices: current, events };
        await save();
        update('connected');
        onChange();
        return view();
      }),
      setByCourse: (on) => serial(async () => {
        if (id === 'teams' || !selection?.choices?.length) throw new ConnectionError('Choose a calendar first.');
        const changed = { ...selection, byCourse: on === true };
        await store.write(preferences, JSON.stringify(changed));
        selection = changed;
        onChange();
        return view();
      }),
      disconnect: () => serial(async () => {
        await auth.disconnect();
        await fs.rm(path.join(store.directory, preferences), { force: true });
        selection = null;
        account = null;
        update(definition.clientId ? 'ready' : 'unavailable');
        return view();
      }),
      sync: () => serial(async () => {
        if (status !== 'connected' || !selection?.choices?.length) return;
        try {
          if (id === 'teams') { onPosts(await adapter.posts(selection.choices.map(({ id }) => id))); return; }
          await publishDeadlines();
        } catch (error) {
          if (error.reconnect) needsAttention(error);
          throw error;
        }
      }),
    });
  }
  const requireConnection = (id) => {
    if (!connections.has(id)) throw new ConnectionError('Choose a supported connector.');
    return connections.get(id);
  };
  return {
    load: () => Promise.all([...connections.values()].map((connection) => connection.load())),
    views: () => [...connections.values()].map((connection) => connection.view()),
    connect: (id, credentials) => requireConnection(id).connect(credentials),
    async connectCalendar(id) {
      if (id !== 'google' && id !== 'outlook') throw new ConnectionError('Choose Google Calendar or Outlook Calendar.');
      const connection = requireConnection(id);
      const choices = await connection.connect();
      if (connection.view().selection.length) return { choices, publishing: true };
      try {
        await connection.select(['new-calendar']);
        return { choices, publishing: true };
      } catch {
        return { choices, publishing: false, detail: 'Choose an existing writable calendar or try creating the OnTheSamePage calendar again.' };
      }
    },
    choices: (id) => requireConnection(id).choices(),
    cancel: (id) => requireConnection(id).cancel(),
    select: (id, values) => requireConnection(id).select(values),
    setByCourse: (id, on) => requireConnection(id).setByCourse(on),
    disconnect: (id) => requireConnection(id).disconnect(),
    sync: (id) => requireConnection(id).sync(),
  };
}

module.exports = { createConnectorService };
