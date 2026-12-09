'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Loads the real UI, walks every page at a wide and a narrow desktop window, and fails on
// a missing element or horizontal overflow. Run with `npm run test:electron`.
const PAGES = ['board', 'activity', 'settings'];
const SIZES = [[1240, 900], [760, 560]];
const SETTINGS_SECTIONS = ['connectors', 'notifications', 'general'];


// Every visible piece of text on the current page against the first solid background behind it.
const CONTRAST_AUDIT = `(() => {
  const parse = (value) => { const m = value.match(/[\\d.]+/g); return m ? { r: +m[0], g: +m[1], b: +m[2], a: m[3] === undefined ? 1 : +m[3] } : null; };
  const channel = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = ({ r, g, b }) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const backdrop = (el) => { for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c && c.a > 0.6) return c; } return { r: 255, g: 255, b: 255, a: 1 }; };
  const bad = [];
  for (const el of document.querySelectorAll('body *')) {
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (box.width < 1 || box.height < 1 || style.visibility === 'hidden' || style.display === 'none' || el.closest('[hidden]') || el.closest('button:disabled')) continue;
    const fg = parse(style.color);
    if (!fg) continue;
    const score = ratio(fg, backdrop(el));
    if (score < 3) bad.push(el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0] + ' "' + el.textContent.trim().slice(0, 24) + '" ' + score.toFixed(2));
  }
  return bad.slice(0, 8);
})()`;

// Sample sign-in states, so the status line and the banner are on the page for the overflow and contrast checks.
const SAMPLE_SITES = JSON.stringify([
  { id: 'avenue', title: 'Avenue', auth: { state: 'waiting-mfa', detail: 'Enter 42 in Microsoft Authenticator.', mfaNumber: '42', checkedAt: 1 }, health: { lastOkAt: null, lastAttemptAt: null, lastError: '' } },
  { id: 'childsmath', title: "Child's Math", auth: { state: 'signed-out', actionRequired: true, detail: 'Approval not answered', mfaNumber: '', checkedAt: 1 }, health: { lastOkAt: null, lastAttemptAt: 1, lastError: 'Not signed in' } },
  { id: 'loncapa', title: 'LON-CAPA', auth: { state: 'blocked', detail: 'LON-CAPA sign-in said: LON-CAPA did not accept the username or password.', mfaNumber: '', checkedAt: 1 }, health: { lastOkAt: null, lastAttemptAt: null, lastError: '' } },
]);

// A linked computer waiting on a phone approval, and one of its sites needing a sign-in.
const SAMPLE_LINK = JSON.stringify({
  enabled: true, hasToken: true, state: 'ok', lastError: '', lastPushAt: null, lastPullAt: null,
  peers: [{
    deviceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Desk in the residence study room', platform: 'win32', lastSeenAt: '2026-11-17T15:04:00.000Z',
    banner: { site: 'avenue', mfaNumber: '42', at: '2026-11-17T15:04:00.000Z' },
    sites: { loncapa: { auth: 'blocked', lastError: 'LON-CAPA did not accept the username or password.' } },
  }],
});

module.exports = async function smoke(window, app) {
  const failures = [];
  const run = (code) => window.webContents.executeJavaScript(code, true);
  try {
    await run(`new Promise((resolve) => { const check = () => document.body.dataset.ready ? resolve() : setTimeout(check, 50); check(); })`);
    await run(`window.ots.initial().then(({ settings }) => window.ots.save({ ...settings, theme: 'light' }))`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (await run(`matchMedia('(prefers-color-scheme: dark)').matches`)) failures.push('light theme was not applied');
    // The real status arrives over IPC; the sample states replace it so every banner row is drawn.
    const status = await run(`window.ots.status().then((value) => value.sites.map((site) => site.id).join(','), (error) => error.message)`);
    if (status !== 'avenue,childsmath,loncapa') failures.push(`app:status lists ${status}`);
    await run(`renderStatus(${SAMPLE_SITES})`);
    const banner = await run(`({ shown: !document.getElementById('signin-banner').hidden, rows: document.querySelectorAll('#signin-banner .review-row').length, dots: document.querySelectorAll('.source-dots').length, number: document.getElementById('signin-banner').textContent.includes('42') })`);
    if (!banner.shown || banner.rows !== 3 || banner.dots !== 0 || !banner.number) failures.push(`sign-in banner: ${JSON.stringify(banner)}`);
    // Link: the section is there, the window never holds a token, and checks without one stay off the network.
    const link = await run(`(async () => {
      const ids = ['link-enabled', 'link-repo', 'link-name', 'link-token', 'link-token-save', 'link-token-remove', 'link-check', 'link-check-result', 'link-peers'];
      const missing = ids.filter((id) => !document.getElementById(id));
      const initial = await window.ots.initial();
      const check = await window.ots.checkLink('example/sync-data').then((value) => value.outcome, (error) => error.message);
      const refused = await window.ots.saveLinkToken('not-a-token').then(() => 'accepted', (error) => error.message);
      return { missing, keys: Object.keys(initial.link).sort().join(','), hasToken: initial.link.hasToken, check, refused, tokenType: document.getElementById('link-token').type };
    })()`);
    if (link.missing.length) failures.push(`link section missing ${link.missing.join(',')}`);
    if (link.keys !== 'enabled,hasToken,lastError,lastPullAt,lastPushAt,peers,state' || link.hasToken !== false) failures.push(`link payload: ${link.keys} hasToken=${link.hasToken}`);
    if (link.check !== 'no-token') failures.push(`check link without a token: ${link.check}`);
    if (!/GitHub token/.test(link.refused)) failures.push(`bad token: ${link.refused}`);
    if (link.tokenType !== 'password') failures.push(`token field is ${link.tokenType}`);
    await run(`renderLink(${SAMPLE_LINK}); document.getElementById('link-repo').value = 'a-rather-long-owner-name/an-equally-long-repository-name-for-sync'; showCheck('GitHub did not accept the token.', true)`);
    const relay = await run(`({ rows: document.querySelectorAll('#signin-banner .review-row').length, text: document.getElementById('signin-banner').textContent, peers: document.getElementById('link-peers').textContent })`);
    if (relay.rows !== 5 || !relay.text.includes('Avenue: Approve sign-in on your phone: 42 (from Desk in the residence study room)') || !relay.peers.includes('Desk in the residence study room')) failures.push(`link relay: ${JSON.stringify(relay)}`);
    const welcome = await run(`document.getElementById('setup-dialog').open && document.getElementById('setup-title').textContent`);
    if (welcome !== 'Welcome to OnTheSamePage') failures.push(`first-run welcome: ${welcome}`);
    const setupProviders = await run(`(() => {
      const original = state.cloudConnectors;
      showSetup(3);
      const available = document.getElementById('setup-content').textContent;
      const unavailable = original.filter(({ status }) => status === 'unavailable').map(({ name }) => name);
      state.cloudConnectors = original.map((item) => ({ ...item, status: 'ready' }));
      showSetup(3);
      const calendar = document.getElementById('setup-content').textContent;
      showSetup(4);
      const school = document.getElementById('setup-content').textContent;
      const finish = document.getElementById('setup-actions').textContent;
      showSetup(0);
      return { available, unavailable, calendar, school, finish };
    })()`);
    if (setupProviders.unavailable.some((name) => setupProviders.available.includes(name))) failures.push('Setup offered unavailable calendar connectors.');
    if (!['Google Calendar', 'Outlook Calendar', 'Apple Calendar'].every((name) => setupProviders.calendar.includes(name))) failures.push('Missing first-run calendar choices.');
    if (!['Microsoft Teams', 'Child’s Math', 'LON-CAPA'].every((name) => setupProviders.school.includes(name)) || setupProviders.finish !== 'Open board') failures.push('Missing first-run course apps or board action.');
    const setupFlow = await run(`(async () => {
      const expectStep = async (step) => {
        for (let wait = 0; wait < 100; wait++) {
          if (state.settings.setupStep === step) return;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error('Setup never reached step ' + step);
      };
      const button = (label) => [...document.querySelectorAll('#setup-actions button')].find(({ textContent }) => textContent === label);
      button('Get started').click();
      await expectStep(1);
      document.getElementById('setup-dialog').close();
      document.getElementById('board-connect').click();
      const resumed = document.getElementById('setup-title').textContent;
      button('Skip for now').click();
      await expectStep(3);
      button('Skip for now').click();
      await expectStep(4);
      button('Open board').click();
      await expectStep(6);
      return { resumed, saved: (await window.ots.initial()).settings.setupStep, closed: !document.getElementById('setup-dialog').open, page: state.page };
    })()`);
    if (setupFlow.resumed !== 'Connect Brightspace' || setupFlow.saved !== 6 || !setupFlow.closed || setupFlow.page !== 'board') failures.push(`onboarding flow: ${JSON.stringify(setupFlow)}`);
    for (const [width, height] of SIZES) {
      window.setContentSize(width, height);
      for (const page of PAGES) {
        const result = await run(`(async () => {
          location.hash = '${page}';
          await new Promise((resolve) => setTimeout(resolve, 120));
          const visible = [...document.querySelectorAll('[data-view]')].filter((section) => !section.hidden).map((section) => section.dataset.view);
          const banner = document.getElementById('signin-banner');
          return { visible, overflow: document.documentElement.scrollWidth > window.innerWidth + 1, globalBanner: banner.parentElement.id === 'app-main' };
        })()`);
        if (result.visible.length !== 1 || result.visible[0] !== page) failures.push(`${width}px ${page}: shows ${result.visible.join(',') || 'nothing'}`);
        if (result.overflow) failures.push(`${width}px ${page}: horizontal overflow`);
        if (!result.globalBanner) failures.push(`${page}: sign-in prompt is not global`);
        // Set OTS_CAPTURE to a folder to save a screenshot of each page for visual review.
        if (process.env.OTS_CAPTURE) {
          const image = await window.webContents.capturePage();
          require('node:fs').writeFileSync(require('node:path').join(process.env.OTS_CAPTURE, `${page}-${width}.png`), image.toPNG());
        }
      }
    }
    // Every settings section fits at both sizes, and the sections the student needs are all there.
    for (const [width, height] of SIZES) {
      window.setContentSize(width, height);
      for (const section of SETTINGS_SECTIONS) {
        const result = await run(`(async () => {
          location.hash = 'settings';
          showSection('${section}');
          await new Promise((resolve) => setTimeout(resolve, 80));
          const shown = [...document.querySelectorAll('.group[data-section]')].filter((group) => !group.hidden).map((group) => group.dataset.section);
          return { shown, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
        })()`);
        const expected = section;
        if (result.shown.join(',') !== expected) failures.push(`${width}px settings/${section}: shows ${result.shown.join(',') || 'nothing'}`);
        if (result.overflow) failures.push(`${width}px settings/${section}: horizontal overflow`);
        if (process.env.OTS_CAPTURE) {
          const image = await window.webContents.capturePage();
          require('node:fs').writeFileSync(require('node:path').join(process.env.OTS_CAPTURE, `settings-${section}-${width}.png`), image.toPNG());
        }
      }
    }
    // Notices link to their source and preserve the text in legacy notices.
    const notice = await run(`(() => {
      renderNotices([
        { id: 'n1', course: 'MATH 1ZA3', title: 'Midterm room change', summary: 'The room moved.', readFull: false, url: 'https://avenue.cllmcmaster.ca/d2l/le/news/1/2/view', status: 'unread', summaryBy: 'text' },
        { id: 'n2', course: 'PHYSICS 1D03', title: 'No link here', summary: 'Hello', readFull: true, url: null, status: 'read', priority: 'low', summaryBy: 'ai' },
      ]);
      const list = document.getElementById('list-notices');
      return { links: list.querySelectorAll('.title-link').length, open: [...list.querySelectorAll('button')].filter((b) => b.textContent === 'Open on Avenue').length, legacyText: list.textContent.includes('Hello'), marks: list.querySelectorAll('.summary-by').length };
    })()`);
    if (notice.links !== 1 || notice.open !== 1 || !notice.legacyText || notice.marks) failures.push(`notice links: ${JSON.stringify(notice)}`);
    // Activity displays only student-facing events.
    const feed = await run(`(() => {
      state.events = [];
      appendEvent({ id: 'a', time: Date.now(), message: 'Assignment 6 is due Thu.', kind: 'success', audience: 'user', category: 'new', course: 'PHYSICS 1D03' });
      appendEvent({ id: 'b', time: Date.now(), message: 'Avenue: 3 of 5 courses are in scope.', kind: 'info', audience: 'detail' });
      appendEvent({ id: 'c', time: Date.now(), message: 'Old problem', audience: 'user', category: 'problem', kind: 'error' });
      appendEvent({ id: 'd', time: Date.now(), message: 'Old sign-in request', audience: 'user', category: 'needs-you', kind: 'error' });
      appendEvent({ id: 'e', time: Date.now(), message: 'Homework checked off on LON-CAPA.', audience: 'user', category: 'done' });
      const visible = () => document.getElementById('activity-log').querySelectorAll('.feed-row').length;
      const first = visible();
      return { first, heading: document.querySelector('.feed-day')?.textContent };
    })()`);
    if (feed.first !== 2 || feed.heading !== 'Today') failures.push(`activity feed: ${JSON.stringify(feed)}`);
    const obsolete = await run(`['ai-features', 'ai-provider', 'downloads-avenue', 'course-root'].filter((id) => document.getElementById(id)).join(',')`);
    if (obsolete) failures.push(`obsolete controls: ${obsolete}`);
    // The dark theme: the same pages, with the page really dark and every piece of text readable.
    await run(`window.ots.save({ theme: 'dark' })`);
    window.setContentSize(1240, 900);
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Saving pushes the real status again, so the samples go back on for the contrast audit.
    await run(`renderStatus(${SAMPLE_SITES})`);
    const darkPage = await run(`({ dark: matchMedia('(prefers-color-scheme: dark)').matches, background: getComputedStyle(document.body).backgroundColor, text: getComputedStyle(document.body).color })`);
    if (!darkPage.dark) failures.push('dark theme: the page does not report a dark colour scheme');
    // Settings is audited section by section, since only one is on screen at a time.
    const darkViews = PAGES.flatMap((page) => (page === 'settings' ? SETTINGS_SECTIONS.map((section) => [page, section]) : [[page, null]]));
    for (const [page, section] of darkViews) {
      await run(`location.hash = '${page}'`);
      if (section) await run(`showSection('${section}')`);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const name = section ? `${page}/${section}` : page;
      const weak = await run(CONTRAST_AUDIT);
      if (weak.length) failures.push(`dark ${name}: low contrast: ${weak.join(' | ')}`);
      if (process.env.OTS_CAPTURE) {
        const image = await window.webContents.capturePage();
        require('node:fs').writeFileSync(require('node:path').join(process.env.OTS_CAPTURE, `${section || page}-1240-dark.png`), image.toPNG());
      }
    }
    await run(`window.ots.save({ theme: 'system' })`);
    // The site pages are gone: an old link to one lands on the board.
    const fallback = await run(`(async () => { location.hash = 'avenue'; await new Promise((resolve) => setTimeout(resolve, 120)); return [...document.querySelectorAll('[data-view]')].filter((section) => !section.hidden).map((section) => section.dataset.view).join(','); })()`);
    if (fallback !== 'board') failures.push(`#avenue shows ${fallback}`);
    // An unknown site is refused by the main process.
    const refused = await run(`window.ots.showSignIn('nowhere').then(() => 'accepted', (error) => error.message)`);
    if (refused !== 'Unknown site.') failures.push(`app:show-signin with a bad site: ${refused}`);
    // A real IPC round trip after the hash has changed.
    const saved = await run(`window.ots.save({}).then(() => 'ok', (error) => error.message)`);
    if (saved !== 'ok') failures.push(`save after navigation: ${saved}`);
    // Board round trip through the real IPC: add a card, see it in the right lane, finish it.
    const board = await run(`(async () => {
      const soon = new Date(Date.now() + 2 * 86400000).toISOString();
      const later = new Date(Date.now() + 30 * 86400000).toISOString();
      await window.ots.addCard({ title: 'Smoke soon', dueAt: soon });
      const cards = await window.ots.addCard({ title: 'Smoke later', dueAt: later });
      const lane = (title) => cards.find((card) => card.title === title)?.lane;
      location.hash = 'board';
      await new Promise((resolve) => setTimeout(resolve, 150));
      const week = document.getElementById('list-week').textContent;
      const afterDone = await window.ots.doneCard(cards.find((card) => card.title === 'Smoke soon').id);
      return { soon: lane('Smoke soon'), later: lane('Smoke later'), week, done: afterDone.find((card) => card.title === 'Smoke soon').lane };
    })()`);
    if (board.soon !== 'next7' || board.later !== 'later' || board.done !== 'done') failures.push(`board lanes: ${JSON.stringify(board)}`);
    if (!board.week.includes('Smoke soon')) failures.push('board: new card not rendered in Next 7 days');
    // Paste tasks: the dialog opens, and adding the same list twice through the real IPC adds it once.
    const pasted = await run(`(async () => {
      document.getElementById('import-open').click();
      const open = document.getElementById('import-dialog').open;
      document.getElementById('import-close').click();
      const list = [{ title: 'Pasted task', course: '', kind: 'other', dueAt: null }];
      const rejected = await window.ots.addCards([...list, { title: 'Invalid task', course: {} }]).then(() => false, () => true);
      const results = await Promise.all([window.ots.addCards(list), window.ots.addCards(list)]);
      const added = results.reduce((sum, result) => sum + result.added, 0);
      const skipped = results.reduce((sum, result) => sum + result.skipped, 0);
      return { open, closed: !document.getElementById('import-dialog').open, rejected, added, skipped };
    })()`);
    if (!pasted.open || !pasted.closed || !pasted.rejected || pasted.added !== 1 || pasted.skipped !== 1) failures.push(`paste tasks: ${JSON.stringify(pasted)}`);
    // Exercise provider selection in a copy of the dialog with no real model calls.
    const importScript = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'import.js'), 'utf8');
    const selection = await run(`(async () => {
      const fixture = document.createElement('div');
      fixture.append(document.getElementById('import-open').cloneNode(true), document.getElementById('import-dialog').cloneNode(true));
      document.body.append(fixture);
      const getElementById = (id) => fixture.querySelector('#' + id);
      const pending = [];
      const ots = { aiProviders: () => new Promise((resolve) => pending.push(resolve)) };
      ((window, document, localStorage) => {
        ${importScript}
      })({ ots, tickets: window.tickets }, { getElementById }, { getItem: () => 'ollama:removed' });
      const open = getElementById('import-open');
      const select = getElementById('import-provider');
      try {
        open.click();
        getElementById('import-close').click();
        open.click();
        const [old, current] = pending;
        current([{ id: 'claude', label: 'Claude' }]);
        await Promise.resolve();
        const cloudUnselected = select.value === '' && getElementById('import-submit').disabled;
        old([{ id: 'ollama:old', label: 'Ollama (local)' }]);
        await Promise.resolve();
        return { cloudUnselected, staleIgnored: select.options.length === 2 && select.options[1].value === 'claude' };
      } finally { fixture.remove(); }
    })()`);
    if (!selection.cloudUnselected || !selection.staleIgnored) failures.push(`paste tasks provider selection: ${JSON.stringify(selection)}`);
    // The Mac hides the power preference.
    const computer = await run(`(async () => {
      const ids = ['keep-awake', 'connected-list', 'connector-catalogue'];
      const missing = ids.filter((id) => !document.getElementById(id));
      const isMac = navigator.userAgent.includes('Mac');
      const hidden = (id) => getComputedStyle(document.getElementById(id).closest('.row')).display === 'none';
      return { missing, awakeHidden: hidden('keep-awake'), isMac };
    })()`);
    if (computer.missing.length) failures.push(`settings rows missing ${computer.missing.join(',')}`);
    if (computer.awakeHidden !== computer.isMac) failures.push(`not-mac rows: ${JSON.stringify(computer)}`);
    const catalogue = await run(`(() => {
      showPage('settings');
      showSection('connectors');
      const add = document.getElementById('add-connector');
      add.click();
      const section = document.getElementById('connector-catalogue');
      return {
        shown: document.getElementById('catalogue-dialog').open,
        headings: [...section.querySelectorAll('h3')].map(({ textContent }) => textContent),
        names: section.textContent,
        oldPanels: document.querySelectorAll('.group[data-section="accounts"], .group[data-section="sources"], #ai-model').length,
      };
    })()`);
    if (!catalogue.shown || catalogue.headings.join(',') !== 'Course apps,Calendars' || catalogue.oldPanels) failures.push(`connector settings: ${JSON.stringify(catalogue)}`);
    for (const provider of ['D2L Brightspace (Avenue to Learn)', 'Microsoft Teams', 'Google Calendar', 'Outlook Calendar']) {
      if (!catalogue.names.includes(provider)) failures.push(`missing provider in connector catalogue: ${provider}`);
    }

  } catch (error) {
    failures.push(error.message);
  }
  if (failures.length) { process.stderr.write(`Smoke test failed:\n${failures.join('\n')}\n`); app.exit(1); return; }
  process.stdout.write(`Smoke test passed: ${PAGES.length} pages at ${SIZES.length} sizes.\n`);
  app.exit(0);
};
