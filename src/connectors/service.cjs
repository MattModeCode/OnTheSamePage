'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createOAuth, ConnectionError } = require('./oauth.cjs');
const { credentialFile } = require('./vault.cjs');
const { providers } = require('./providers.cjs');
const { createApi, calendarAdapter, teamsAdapter, digest } = require('./sync.cjs');
const { appleAdapter, validCredentials } = require('./icloud.cjs');
const { eventTimes } = require('../board/event-times.cjs');
const { sourceProgress } = require('../board/auto-done.cjs');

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
    const view = () => ({ id, name: definition.name, status, requiresSignIn, selection: selection?.choices || [] });
    const configured = () => {
      if (!definition.clientId) throw new ConnectionError(`${definition.name} is unavailable in this build.`);
    };

    connections.set(id, {
      view,
      async load() {
        if (!definition.clientId) return;
        selection = JSON.parse((await read(preferences))?.toString() || 'null');
        account = selection?.account || null;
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
        const destination = selected[0] || (id === 'teams' ? null : choices.find(({ name }) => name === 'OnTheSamePage') || await adapter.createCalendar());
        const current = id === 'teams' ? selected : [destination];
        const same = id !== 'teams' && selection?.choices?.[0]?.id === destination?.id;
        selection = { account: account ?? await accountId(), choices: current, events: same ? selection.events : {} };
        await store.write(preferences, JSON.stringify(selection));
        update('connected');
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
          const [destination] = selection.choices;
          const valid = cards().filter((card) => card.dueAt && card.status !== 'archived').sort((a, b) => a.dueAt.localeCompare(b.dueAt));
          let remaining = 30;
          for (const card of valid) {
            // Include the published interval so older events are corrected once, using their stored IDs.
            const signature = digest(JSON.stringify([card.title, eventTimes(card.dueAt), card.course, card.url, sourceProgress(card)]));
            const entry = selection.events[card.id];
            if (entry?.signature === signature) continue;
            if (!remaining--) break;
            const eventId = await adapter.put(destination.id, card, entry?.id);
            selection.events[card.id] = { id: eventId, signature };
            await store.write(preferences, JSON.stringify(selection));
          }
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
    disconnect: (id) => requireConnection(id).disconnect(),
    sync: (id) => requireConnection(id).sync(),
  };
}

module.exports = { createConnectorService };
