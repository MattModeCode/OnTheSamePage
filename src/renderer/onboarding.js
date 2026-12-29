'use strict';

// Onboarding: welcome, connect, preferences, then the app window on the
// right grows to fill the screen and becomes the board. Contract: docs/revamp-contracts.md.
// Relies on renderer.js globals (state, api, applySettings, writeSettings, connectConnector, availableCloud, cloudConnected,
// hasMacCalendar, usesMcMasterSignIn, showCourses, showCloud, showAppleCalendar, showPage, toast), all defined before the first run().
(() => {
  const STEP_ORDER = ['welcome', 'connect', 'prefs'];
  const DONE = 6;
  const EXIT_MS = 250;
  const GROW_MS = 1000;
  const LEAVE_MS = 350;
  const WIN_HEIGHT = 640;
  const SCHOOL = ['avenue', 'childsmath', 'loncapa'];
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, reduced() ? Math.min(ms, 30) : ms));
  const { el, icon, textButton } = window.tickets;

  let root = null;
  let stage = null;
  let segs = null;
  let current = 'welcome';
  let running = null;
  let busy = false;
  let connectList = null;
  const connectorStates = new Map();
  let connectSignature;
  let stopCloud = () => {};

  function mark(size) {
    const svg = icon('logo');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    return svg;
  }

  const heading = (text, large = false) => {
    const h1 = el('h1', `onb-h1${large ? ' onb-h1--large' : ''}`, text);
    h1.tabIndex = -1;
    return h1;
  };
  const para = (text, className = '') => el('p', `onb-p ${className}`.trim(), text);
  const inkButton = (label, task) => textButton(label, 'ink-button spring', task);
  const quietButton = (label, task) => textButton(label, 'text-button', task);

  // ---- the application window on the right: a mock of the real board, tilted, never the user's data ----
  const NAV = [['board', 'Board'], ['activity', 'Activity'], ['settings', 'Settings']];
  const SAMPLE = [
    ['Next 7 days', [['PHYSICS 1D03', 'Homework set 6', 'Tomorrow 9:00 AM', 'red', 'LON-CAPA', 'loncapa'], ['MATH 1ZC3', 'Quiz 4', 'Friday 11:59 PM', 'yellow', 'Brightspace', 'avenue']]],
    ['Later', [['ENG 1P13', 'Computing assignment 3', 'In 12 days', 'grey', 'Brightspace', 'avenue'], ['CHEM 1E03', 'Lab report 2', 'Dec 21', 'grey', 'Brightspace', 'avenue']]],
    ['Notices', [['MATH 1ZC3', 'Midterm room has changed', 'Today', 'grey', 'Brightspace', 'avenue']]],
  ];

  function sampleTicket([course, title, due, tone, source, site]) {
    const card = el('div', 'onbw-ticket');
    const pills = el('div', 'onbw-pills');
    const dot = el('i', 'onbw-dot');
    dot.dataset.site = site;
    const duePill = el('span', `onbw-pill onbw-pill--${tone}`);
    duePill.append(el('i', 'onbw-dot onbw-dot--due'), document.createTextNode(due));
    const sourcePill = el('span', 'onbw-pill onbw-pill--source');
    sourcePill.append(dot, document.createTextNode(source));
    pills.append(duePill, sourcePill);
    card.append(el('span', 'onbw-course', course), el('span', 'onbw-title', title), pills);
    return card;
  }

  function buildWindow() {
    const frame = el('div', 'onb-win');
    frame.setAttribute('aria-hidden', 'true');
    const bar = el('div', 'onbw-bar');
    bar.append(el('i'), el('i'), el('i'));
    const rail = el('div', 'onbw-rail');
    const logo = mark(40);
    logo.classList.add('onbw-logo');
    rail.append(logo);
    NAV.filter(([name]) => name !== 'activity' || ACTIVITY_ENABLED).forEach(([name, label], index) => {
      const item = el('span', `onbw-nav${index === 0 ? ' is-current' : ''}`);
      item.append(icon(name), document.createTextNode(label));
      rail.append(item);
    });
    const head = el('div', 'onbw-head');
    const chips = el('span', 'onbw-chips');
    chips.append(el('span', 'onbw-chip', 'All courses'), el('span', 'onbw-chip', 'Done'), el('span', 'onbw-add', '+ Add'));
    head.append(el('span', 'onbw-board', 'Board'), chips);
    const columns = el('div', 'onbw-columns');
    for (const [name, tickets] of SAMPLE) {
      const col = el('section', 'onbw-column');
      const title = el('h2', 'onbw-col-title');
      title.append(document.createTextNode(`${name} `), el('span', 'onbw-count', String(tickets.length)));
      col.append(title, ...tickets.map(sampleTicket));
      columns.append(col);
    }
    const main = el('div', 'onbw-main');
    main.append(head, columns);
    const body = el('div', 'onbw-body');
    body.append(rail, main);
    frame.append(bar, body);
    return frame;
  }

  // Scale the mock uniformly and reflow it to the viewport's width for the final frame.
  function place() {
    if (!root) return;
    const { clientWidth: vw, clientHeight: vh } = root;
    const fill = vh / WIN_HEIGHT;
    root.style.setProperty('--win-top', `${Math.round((vh - 32 - WIN_HEIGHT) / 2)}px`);
    root.style.setProperty('--win-top-fill', `${(vh - WIN_HEIGHT) / 2}px`);
    root.style.setProperty('--win-width-fill', `${Math.ceil(vw / fill)}px`);
    root.style.setProperty('--fill', String(fill));
  }

  // ---- steps ----
  function setCurrent(name) {
    current = name;
    for (const known of ['welcome', 'connect', 'signin', 'join', 'prefs', 'grow']) root.classList.toggle(`onb--${known}`, known === name);
    const index = STEP_ORDER.indexOf(name === 'signin' ? 'connect' : name);
    segs.hidden = index < 0;
    [...segs.children].forEach((seg, at) => {
      seg.classList.toggle('is-on', at <= index);
      seg.classList.toggle('is-current', at === index);
    });
    segs.setAttribute('aria-label', `Step ${index + 1} of ${STEP_ORDER.length}`);
  }

  // Old screen leaves left, new one arrives from the right.
  async function show(name, build, { first = false } = {}) {
    if (busy && !first) return;
    busy = true;
    try {
      if (!first) {
        stage.classList.add('screen-out');
        await wait(EXIT_MS);
        if (!root) return;
        stage.classList.remove('screen-out');
      }
      stopCloud();
      stopCloud = () => {};
      setCurrent(name);
      const content = build();
      content.classList.add('screen-in');
      stage.replaceChildren(content);
      stage.scrollTop = 0;
      content.querySelector('h1')?.focus({ preventScroll: true });
    } finally { busy = false; }
  }

  const column = (wide = false) => el('div', `onb-col${wide ? ' onb-col--wide' : ''}`);
  const stagger = (nodes) => nodes.forEach((node, index) => { node.classList.add('up'); node.style.setProperty('--i', String(index)); });

  function saveStep(name) {
    const gate = STEP_ORDER.indexOf(name);
    const saved = state.settings.setupStep;
    if (saved === DONE || gate <= saved) return Promise.resolve();
    return applySettings({ setupStep: gate });
  }

  function welcome() {
    const col = column();
    const actions = el('div', 'onb-actions');
    actions.append(inkButton('Get started', () => go('connect')), quietButton('Sync with my other computer', () => show('join', join)), quietButton('Skip setup', (event) => finish(event.currentTarget)));
    const items = [mark(44), heading('One board for every deadline.', true), para('Brightspace, Child’s Math and LON-CAPA land on one wall, coloured only by how soon they are due.', 'onb-lead'), actions];
    stagger(items);
    col.append(...items);
    return col;
  }

  // A computer that joins gets its tickets from the others, so the rest of setup is skipped.
  function join() {
    const col = column();
    const form = el('form', 'onb-join');
    const field = el('input');
    field.id = 'onb-setup-code';
    field.type = 'password';
    field.autocomplete = 'off';
    field.placeholder = 'ots1-…';
    field.setAttribute('aria-describedby', 'onb-join-error');
    const label = el('label', '', 'Setup code');
    label.htmlFor = field.id;
    const error = el('p', 'form-error');
    error.id = 'onb-join-error';
    error.setAttribute('role', 'alert');
    const connectButton = inkButton('Connect', () => {});
    connectButton.type = 'submit';
    const back = quietButton('Back', () => go('welcome'));
    const actions = el('div', 'onb-actions');
    actions.append(connectButton, back);
    form.append(label, field, error, actions);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (busy || connectButton.disabled) return;
      connectButton.disabled = back.disabled = true;
      error.textContent = '';
      try {
        await loading.during(connectButton, () => writeSettings(() => api.joinLink(field.value)), { label: 'Connecting' });
      } catch (failure) {
        error.textContent = failure.message;
        field.focus();
        return;
      } finally { connectButton.disabled = back.disabled = false; }
      await finish(connectButton);
    });
    col.append(
      heading('Sync with your other computer'),
      para('On that computer, open Settings, then Devices. Turn on sync, choose Copy setup code and paste the code here.'),
      form,
      para('Your tickets come from that computer, so you can skip the rest of setup. To check your courses from this one too, connect them later in Settings.', 'onb-note'),
    );
    return col;
  }

  const connectedSchool = (id) => Boolean(state.settings.enabled[id]);

  function connectorRows() {
    const { NAMES, groupOf } = window.connectorCatalog;
    const rows = SCHOOL.map((id) => ({ id, group: 'course', name: NAMES[id], on: connectedSchool(id), add: () => show('signin', () => signin(id)) }));
    if (hasMacCalendar()) {
      rows.push({ id: 'apple', group: 'calendar', name: NAMES.apple, on: Boolean(state.settings.appleCalendar), add: async () => {
        if ((await api.calendarAccess(true)) !== 'granted') throw new Error('Allow Calendar access in System Settings to connect.');
        showAppleCalendar(paintConnect);
      } });
    }
    for (const item of availableCloud()) {
      if (!NAMES[item.id]) continue;
      rows.push({ id: item.id, group: groupOf(item.id)?.id ?? 'calendar', name: NAMES[item.id], on: cloudConnected(item), add: () => showCloud(item, paintConnect) });
    }
    return rows;
  }

  function connectedPill() {
    const pill = el('span', 'onb-pill');
    pill.append(icon('check'), document.createTextNode('Connected'));
    return pill;
  }

  function paintConnect() {
    if (!connectList || current !== 'connect') return;
    const rows = connectorRows();
    const signature = JSON.stringify([rows.map(({ id, on }) => [id, on]), state.cloudConnectors]);
    if (connectSignature === signature) return;
    connectSignature = signature;
    const sections = window.connectorCatalog.GROUPS.map((group) => {
      const inGroup = rows.filter((row) => row.group === group.id);
      if (!inGroup.length) return null;
      const section = el('section', 'onb-group');
      section.append(el('h2', 'onb-group-title', group.title));
      for (const row of inGroup) {
        const line = el('div', 'onb-row');
        let action;
        if (row.on) {
          action = connectedPill();
          if (connectorStates.get(row.id) === false) loading.enter([action], 'pop');
        }
        else {
          action = textButton('Add', 'chip-button spring', async () => {
            action.disabled = true;
            try { await loading.during(action, row.add, { label: `Connecting ${row.name}` }); } catch (error) { toast(error.message, 'error'); } finally { action.disabled = false; }
          });
          action.setAttribute('aria-label', `Add ${row.name}`);
        }
        connectorStates.set(row.id, row.on);
        line.append(window.connectorCatalog.logo(row.id), el('span', 'onb-row-name', row.name), action);
        section.append(line);
      }
      return section;
    }).filter(Boolean);
    const note = connectedSchool('avenue') && usesMcMasterSignIn('avenue') ? [para('One McMaster sign-in covers Brightspace and any other site that uses it.', 'onb-note')] : [];
    connectList.replaceChildren(...sections, ...note);
  }

  function connect() {
    const col = column(true);
    const list = el('div', 'onb-list');
    const actions = el('div', 'onb-actions');
    actions.append(inkButton('Continue', () => go('prefs')), quietButton('Skip for now', () => go('prefs')));
    col.append(heading('Connect your courses'), list, actions);
    // The initial snapshot already contains the connector data.
    connectList = list;
    connectSignature = undefined;
    paintConnect();
    stagger([...list.children]);
    stopCloud = api.onCloud((connectors) => { state.cloudConnectors = connectors; paintConnect(); });
    return col;
  }

  // The site's own sign-in pages, drawn by the sign-in panel.
  function signin(id) {
    const col = column();
    const box = el('div', 'onb-signin');
    let handle = { cancel() {}, destroy() {} };
    col.append(quietButton('Back', () => { handle.cancel(); go('connect'); }), box);
    queueMicrotask(() => {
      handle = window.signinPanel.mount(box, {
        site: id,
        school: id === 'avenue' ? state.settings.brightspaceHost : undefined,
        onDone: async () => {
          try {
            await loading.during(box, () => connectConnector(id, { reconnect: true }), {
              label: 'Checking connection', placeholder: window.signinPanel.placeholder,
            });
          } catch (error) { toast(error.message, 'error'); }
          await go('connect');
          if (id === 'avenue' && connectedSchool('avenue')) showCourses();
        },
        onCancel: () => go('connect'),
      });
    });
    return col;
  }

  function switchRow(label, checked, onChange) {
    const row = el('label', 'onb-row onb-row--switch');
    const control = el('span', 'switch');
    const input = el('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.setAttribute('aria-label', label);
    input.addEventListener('change', async () => {
      input.disabled = true;
      try {
        await loading.during(row, () => onChange(input.checked, input), { label: 'Saving preference' });
      } finally { input.disabled = false; }
    });
    control.append(input, el('span'));
    row.append(el('span', 'onb-row-name', label), control);
    return row;
  }

  function prefs() {
    const col = column(true);
    const notify = switchRow('Notify me before work is due', state.settings.notifications.enabled, async (on, input) => {
      try {
        await applySettings({ notifications: { ...state.settings.notifications, enabled: on, firstAsked: true } });
        // The test notification is what makes the system ask for permission.
        if (on) await api.testNotification();
      } catch (error) { input.checked = !on; toast(error.message, 'error'); }
    });
    const login = switchRow('Open at login', state.settings.launchAtLogin, async (on, input) => {
      try { await applySettings({ launchAtLogin: on }); } catch (error) { input.checked = !on; toast(error.message, 'error'); }
    });
    const themeRow = el('div', 'onb-row');
    const choices = el('span', 'onb-choices');
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'Theme');
    const paintTheme = () => [...choices.children].forEach((chip) => chip.setAttribute('aria-pressed', String(chip.dataset.value === state.settings.theme)));
    for (const [value, label] of [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]) {
      const chip = textButton(label, 'chip-button chip-choice spring', async () => {
        try { await loading.during(chip, () => applySettings({ theme: value }), { label: 'Saving theme' }); paintTheme(); } catch (error) { toast(error.message, 'error'); }
      });
      chip.dataset.value = value;
      choices.append(chip);
    }
    paintTheme();
    themeRow.append(el('span', 'onb-row-name', 'Theme'), choices);
    const actions = el('div', 'onb-actions');
    actions.append(inkButton('Finish', (event) => finish(event.currentTarget)), quietButton('Back', () => go('connect')));
    const items = [heading('Before you start'), notify, login, themeRow, actions];
    stagger(items);
    col.append(...items);
    return col;
  }

  const BUILDERS = { welcome, connect, prefs };

  async function go(name) {
    if (busy) return;
    await show(name, BUILDERS[name]);
    if (root) await saveStep(name).catch((error) => toast(error.message, 'error'));
  }

  // ---- the end: the window grows to fill the screen, then the real board takes its place ----
  async function finish(button) {
    if (busy) return;
    busy = true;
    try { await loading.during(button, () => applySettings({ setupStep: DONE }), { label: 'Saving setup' }); }
    catch (error) {
      busy = false;
      toast(error.message, 'error');
      return;
    }
    stopCloud();
    stopCloud = () => {};
    stage.inert = true;
    stage.classList.add('screen-out');
    setCurrent('grow');
    await wait(GROW_MS + 100);
    showPage('board');
    root.classList.add('onb--leave');
    await wait(LEAVE_MS);
    teardown();
    window.tour.offer();
  }

  function teardown() {
    window.removeEventListener('resize', place);
    stopCloud();
    stopCloud = () => {};
    document.querySelector('.app')?.removeAttribute('inert');
    root?.remove();
    root = null; stage = null; segs = null; connectList = null;
    busy = false;
    connectorStates.clear();
    const resolve = running?.resolve;
    running = null;
    resolve?.();
  }

  async function sequence() {
    const resume = state.settings.setupStep;
    const start = resume >= 1 && resume < DONE ? STEP_ORDER[Math.min(resume, STEP_ORDER.length - 1)] : 'welcome';
    await show(start, BUILDERS[start], { first: true });
  }

  // Runs the first-run flow; resolves once the board is showing.
  function run() {
    if (running) return running.promise;
    const job = {};
    job.promise = new Promise((resolve) => { job.resolve = resolve; });
    running = job;
    root = el('div', 'onb');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Set up OnTheSamePage');
    const left = el('div', 'onb-left');
    segs = el('div', 'onb-segs');
    segs.setAttribute('role', 'img');
    for (let at = 0; at < STEP_ORDER.length; at += 1) segs.append(el('span', 'onb-seg'));
    stage = el('div', 'onb-stage');
    left.append(segs, stage);
    const panel = el('div', 'onb-panel');
    panel.append(buildWindow());
    root.append(left, panel);
    document.body.append(root);
    // The app behind is out of the tab order and out of reach of shortcuts until the board is shown.
    document.querySelector('.app')?.setAttribute('inert', '');
    place();
    window.addEventListener('resize', place);
    sequence().catch((error) => { toast(error.message, 'error'); teardown(); });
    return job.promise;
  }

  window.onboarding = Object.freeze({ run });
})();
