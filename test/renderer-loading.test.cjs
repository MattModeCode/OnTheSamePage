'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const loading = require('../src/renderer/loading.js');

function node(tag, className = '', textContent = '') {
  const classes = new Set(className.split(' ').filter(Boolean));
  const attributes = new Map();
  const listeners = new Map();
  return {
    tag, className, textContent, children: [], dataset: {}, styles: {}, value: '',
    ownerDocument: { createElement: (name) => node(name) },
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
      toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
    },
    style: { setProperty(name, value) { this.owner.styles[name] = value; }, owner: null },
    setAttribute: (name, value) => attributes.set(name, value),
    getAttribute: (name) => attributes.get(name),
    removeAttribute: (name) => attributes.delete(name),
    get firstElementChild() { return this.children[0]; },
    addEventListener: (name, listener) => listeners.set(name, listener),
    fire: (name, event) => listeners.get(name)?.(event),
    focus() { this.focused = true; },
    showModal() { this.open = true; },
    close() { this.open = false; this.fire('close'); },
    get options() { return this.children; },
    append(...children) {
      children.forEach((child) => {
        child.remove = () => { this.children = this.children.filter((other) => other !== child); };
        this.children.push(child);
      });
    },
    replaceChildren(...children) { this.children = []; this.append(...children); },
    querySelectorAll(selector) { return this.children.filter((child) => child.classList.contains(selector.slice(1))); },
    querySelector(selector) { return this.querySelectorAll(selector)[0]; },
  };
}

function element(...args) {
  const result = node(...args);
  result.style.owner = result;
  return result;
}

const read = (file) => readFileSync(path.join(__dirname, '..', 'src', 'renderer', file), 'utf8');

function timers(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return (ms) => t.mock.timers.tick(ms);
}

test('fast work never creates a placeholder and clears the busy announcement', async (t) => {
  const tick = timers(t);
  const region = element('section');
  let shown = 0;
  const result = await loading.during(region, () => Promise.resolve('ready'), { placeholder: () => { shown += 1; } });
  tick(120);
  assert.equal(result, 'ready');
  assert.equal(shown, 0);
  assert.equal(region.getAttribute('aria-busy'), undefined);
  assert.deepEqual(region.children, []);
});

test('slow work shows an accessible busy state and swaps immediately when it settles', async (t) => {
  const tick = timers(t);
  const region = element('section');
  const job = Promise.withResolvers();
  const pending = loading.during(region, () => job.promise, { placeholder: () => element('div', 'skeleton') });
  assert.equal(region.getAttribute('aria-busy'), 'true');
  assert.equal(region.children[0].textContent, 'Loading');
  assert.ok(region.children[0].className === 'visually-hidden');
  tick(119);
  assert.equal(region.children.length, 1);
  tick(1);
  assert.equal(region.children[1].getAttribute('aria-hidden'), 'true');
  job.resolve('ready');
  region.append(element('p', '', await pending));
  assert.equal(region.getAttribute('aria-busy'), undefined);
  assert.deepEqual(region.children.map(({ textContent }) => textContent), ['ready']);
});

test('replacement, cancellation and rejection all clean up without affecting newer work', async (t) => {
  const tick = timers(t);
  const region = element('section');
  const stale = loading.begin(region);
  const job = Promise.withResolvers();
  const pending = loading.during(region, () => job.promise, { placeholder: () => element('div', 'skeleton') });
  stale();
  tick(120);
  assert.equal(region.children.length, 2);
  job.reject(new Error('Offline'));
  await assert.rejects(pending, /Offline/);
  assert.equal(region.getAttribute('aria-busy'), undefined);
  const closed = loading.begin(region, { placeholder: () => assert.fail('Closed region painted a placeholder') });
  loading.cancel(region);
  closed();
  tick(120);
  assert.deepEqual(region.children, []);
});

function renderer(api, { reduced = false } = {}) {
  const fields = new Map();
  const get = (id) => {
    if (!fields.has(id)) fields.set(id, element('div'));
    return fields.get(id);
  };
  const document = {
    body: element('body'), getElementById: get, querySelectorAll: () => [],
  };
  const window = {
    ots: api, tickets: {
      el: element, icon: () => element('svg'), textButton: (label, style) => element('button', style, label),
    },
    matchMedia: () => ({ matches: reduced }),
    addMenu: { shake() {} },
    connectorCatalog: { GROUPS: [{ title: 'Course sites', ids: ['avenue', 'echo', 'loncapa'] }] },
  };
  const context = {
    document, window, setTimeout, clearTimeout, location: { hash: '' }, navigator: { userAgent: '' },
    Option: class {},
    localStorage: { getItem: () => null, setItem() {} },
  };
  const run = (source) => runInNewContext(source, context);
  run(read('loading.js'));
  run(read('board-layout.js'));
  const source = read('renderer.js');
  run(source.slice(0, source.lastIndexOf('start().catch')));
  return { run, get };
}

test('reduced motion keeps slow placeholders static and skips entry animations', async (t) => {
  const tick = timers(t);
  const { run, get } = renderer({}, { reduced: true });
  const region = get('test');
  run("loading.begin($('test'), { placeholder: () => el('span', 'skeleton') });");
  tick(120);
  assert.ok(region.children[1].classList.contains('skeleton'));
  assert.match(read('motion.css'), /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.skeleton \{ animation: none/);
  run("loading.cancel($('test')); loading.enter([$('test')]);");
  assert.equal(region.classList.contains('up'), false);
  assert.equal(region.getAttribute('aria-busy'), undefined);
});

test('startup uses ticket, notice and Done placeholders and waits before painting empty lanes', async (t) => {
  const tick = timers(t);
  const job = Promise.withResolvers();
  const { run, get } = renderer({ initial: () => job.promise });
  const pending = run(`
    bind = () => {};
    showPage = () => {};
    renderStatus = () => {};
    globalThis.showSection = () => {};
    globalThis.renderLink = () => {};
    globalThis.renderSettings = () => {};
    globalThis.renderConnectors = () => {};
    globalThis.connectorPlaceholders = () => el('div');
    globalThis.settingsPlaceholders = () => el('div');
    start();
  `);
  run('renderBoard(); renderNotices(); setDone(true);');
  assert.equal(get('list-week').firstElementChild.textContent, 'Loading');
  tick(120);
  const week = get('list-week');
  const notices = get('list-notices');
  const done = get('list-done');
  assert.ok(week.children[1].children[0].classList.contains('skeleton-ticket'));
  assert.ok(notices.children[1].children[0].classList.contains('skeleton-notice'));
  assert.ok(done.children[1].classList.contains('grid'));
  assert.ok(get('activity-log').children[1].firstElementChild.classList.contains('skeleton-feed'));
  job.resolve({ settings: { setupStep: 6 }, cards: [], notices: [], courses: [], events: [] });
  await pending;
  for (const [lane, empty] of [[week, 'Nothing due this week'], [notices, 'No notices'], [done, 'Nothing finished yet']]) {
    assert.equal(lane.getAttribute('aria-busy'), undefined);
    assert.equal(lane.children.length, 1);
    assert.equal(lane.firstElementChild.textContent, empty);
  }
  assert.ok(done.firstElementChild.classList.contains('board-entry-up'));
});

test('course chooser shows checkbox-shaped skeleton rows and replaces them without moving focus', async (t) => {
  const tick = timers(t);
  const job = Promise.withResolvers();
  const { run, get } = renderer({ avenueCourses: () => job.promise });
  run('state.settings = {}; showCourses();');
  const content = get('setup-content');
  assert.equal(content.getAttribute('aria-busy'), 'true');
  tick(120);
  const placeholder = content.children[1];
  assert.ok(placeholder.classList.contains('choice-skeleton'));
  assert.equal(placeholder.children.length, 3);
  assert.ok(placeholder.firstElementChild.firstElementChild.classList.contains('choice-skeleton-check'));
  job.resolve([{ isActive: true, orgUnitId: 1, name: 'Example course' }]);
  await new Promise(setImmediate);
  assert.equal(content.getAttribute('aria-busy'), undefined);
  const row = content.firstElementChild.firstElementChild;
  assert.equal(row.firstElementChild.type, 'checkbox');
  assert.ok(row.classList.contains('up'));
  assert.ok(get('setup-title').focused);
});

test('loading regions are mounted and the shared script precedes their consumers', () => {
  const html = read('index.html');
  const scripts = [...html.matchAll(/<script src="([^"]+)"/g)].map(([, file]) => file);
  for (const consumer of ['settings.js', 'signin-panel.js', 'renderer.js', 'import.js', 'onboarding.js']) {
    assert.ok(scripts.indexOf('loading.js') >= 0 && scripts.indexOf('loading.js') < scripts.indexOf(consumer));
  }
  for (const id of ['list-done', 'activity-log', 'connected-list', 'setup-content', 'cloud-content', 'import-model', 'import-workspace', 'settings-signin-panel']) {
    assert.ok(html.includes(`id="${id}"`));
  }
  for (const file of ['motion.css', 'signin-panel.js', 'onboarding.js']) {
    assert.doesNotMatch(read(file), /spinner|rotate-infinite|ots-dot/);
  }
});

test('Settings placeholders reuse connector row geometry and mirror reminder controls', () => {
  const { run, get } = renderer({});
  run(read('settings.js'));
  const groups = run('connectorPlaceholders()');
  const rows = groups.firstElementChild.children[1].children;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].children.map(({ className }) => className), [
    'skeleton connector-skeleton-logo', 'row-name', 'skeleton connector-skeleton-button',
  ]);
  const reminder = element('div', 'row settings-reminder');
  reminder.append(element('span', 'switch'));
  get('settings-notifications').append(reminder);
  const placeholder = run("settingsPlaceholders($('settings-notifications'))");
  assert.deepEqual(placeholder.firstElementChild.children.slice(1).map(({ className }) => className), [
    'skeleton settings-reminder-skeleton', 'skeleton settings-switch-skeleton',
  ]);
});

test('instant preview ignores stale input and works without waiting for model discovery', async () => {
  const providers = Promise.withResolvers();
  const older = Promise.withResolvers();
  const { run, get } = renderer({
    aiProviders: () => providers.promise,
    aiExtract: (id, text) => {
      assert.equal(id, 'instant');
      return text === 'old' ? older.promise : Promise.resolve([{ title: text }]);
    },
  });
  run(read('import.js'));
  run('window.importTasks.open();');
  const draft = get('import-text');
  const submit = get('import-submit');
  const preview = get('import-preview');
  draft.value = 'old';
  const pending = draft.fire('input');
  assert.equal(submit.disabled, true);
  draft.value = 'new';
  await draft.fire('input');
  assert.equal(submit.disabled, false);
  older.resolve([{ title: 'stale' }]);
  await pending;
  assert.equal(preview.firstElementChild.firstElementChild.firstElementChild.textContent, 'new');
  providers.reject(new Error('offline'));
  await new Promise(setImmediate);
  assert.equal(submit.disabled, false);
  draft.value = '';
  await draft.fire('input');
  assert.equal(submit.disabled, true);
  assert.equal(preview.hidden, true);
});

test('switching to instant or closing ignores a late model answer', async () => {
  const extraction = Promise.withResolvers();
  const { run, get } = renderer({
    aiProviders: async () => [{ id: 'claude', label: 'Claude' }],
    aiExtract: (id) => id === 'instant' ? Promise.resolve([{ title: 'local' }]) : extraction.promise,
  });
  run(read('import.js'));
  run('window.importTasks.open();');
  await new Promise(setImmediate);
  const select = get('import-provider');
  const submit = get('import-submit');
  get('import-text').value = 'local';
  select.value = 'claude';
  await select.fire('change');
  const pending = get('import-form').fire('submit', { preventDefault() {} });
  assert.equal(submit.getAttribute('aria-busy'), 'true');
  get('import-back').fire('click');
  await new Promise(setImmediate);
  assert.equal(select.value, 'instant');
  assert.equal(submit.disabled, false);
  assert.equal(submit.getAttribute('aria-busy'), undefined);
  get('import-dialog').close();
  extraction.resolve([{ title: 'An old result' }]);
  await pending;
  assert.deepEqual(get('import-preview').children, []);
});
