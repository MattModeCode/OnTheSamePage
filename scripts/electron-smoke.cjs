'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { screen } = require('electron');
const { openNotices } = require('../src/notices/store.cjs');

// Loads the real UI, walks every page at a wide and a narrow desktop window, and fails on
// a missing element or horizontal overflow. Run with `npm run test:electron`.
const PAGES = ['board', 'calendar', 'settings'];
const SIZES = [[1240, 900], [760, 560]];
const SETTINGS_SECTIONS = ['connectors', 'notifications', 'devices', 'general'];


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
  { id: 'avenue', title: 'Brightspace', auth: { state: 'waiting-mfa', detail: 'Enter 42 in Microsoft Authenticator.', mfaNumber: '42', checkedAt: 1 }, health: { lastOkAt: null, lastAttemptAt: null, lastError: '' } },
  { id: 'childsmath', title: "Child's Math", auth: { state: 'signed-out', actionRequired: true, detail: 'Approval not answered', mfaNumber: '', checkedAt: 1 }, health: { lastOkAt: null, lastAttemptAt: 1, lastError: 'Not signed in' } },
  { id: 'loncapa', title: 'LON-CAPA', auth: { state: 'blocked', passwordPaused: true, detail: 'LON-CAPA did not accept the username or password.', mfaNumber: '', checkedAt: 1 }, health: { lastOkAt: null, lastAttemptAt: null, lastError: '' } },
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

module.exports = async function smoke(window, app, showDescribe) {
  const failures = [];
  const run = async (label, code) => {
    try {
      return await window.webContents.executeJavaScript(code, true);
    } catch (error) {
      throw new Error(label + ': ' + error.message, { cause: error });
    }
  };
  try {
    await run('renderer startup', `new Promise((resolve) => { const check = () => document.body.dataset.ready ? resolve() : setTimeout(check, 50); check(); })`);
    await run('save light theme', `window.ots.initial().then(({ settings }) => window.ots.save({ ...settings, theme: 'light' }))`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (await run('light theme', `matchMedia('(prefers-color-scheme: dark)').matches`)) failures.push('light theme was not applied');
    // The real status arrives over IPC; the sample states replace it so every banner row is drawn.
    const status = await run('site status', `window.ots.status().then((value) => value.sites.map((site) => site.id).join(','), (error) => error.message)`);
    if (status !== 'avenue,childsmath,loncapa') failures.push(`app:status lists ${status}`);
    await run('render sample sign-ins', `renderStatus(${SAMPLE_SITES})`);
    const banner = await run('sign-in banner', `({ shown: !document.getElementById('signin-banner').hidden, rows: document.querySelectorAll('#signin-banner .review-row').length, dots: document.querySelectorAll('.source-dots').length, number: document.getElementById('signin-banner').textContent.includes('42') })`);
    if (!banner.shown || banner.rows !== 3 || banner.dots !== 0 || !banner.number) failures.push(`sign-in banner: ${JSON.stringify(banner)}`);
    // Link: the section is there, the window never holds a token, and checks without one stay off the network.
    const link = await run('Link settings', `(async () => {
      const ids = ['link-enabled', 'link-repo', 'link-name', 'link-token', 'link-token-save', 'link-token-remove', 'link-check', 'link-check-result', 'link-copy-code', 'link-peers'];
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
    await run('render sample Link relay', `renderLink(${SAMPLE_LINK}); document.getElementById('link-repo').value = 'a-rather-long-owner-name/an-equally-long-repository-name-for-sync'; showCheck('GitHub did not accept the token.', true)`);
    const relay = await run('Link relay', `({ rows: document.querySelectorAll('#signin-banner .review-row').length, text: document.getElementById('signin-banner').textContent, peers: document.getElementById('link-peers').textContent })`);
    if (relay.rows !== 5 || !relay.text.includes('Brightspace: Approve sign-in on your phone: 42 (from Desk in the residence study room)') || !relay.peers.includes('Desk in the residence study room')) failures.push(`link relay: ${JSON.stringify(relay)}`);
    const onboarding = await run('onboarding flow', `(async () => {
      const expect = (condition, message) => {
        if (!condition) throw new Error(message);
      };
      const until = async (description, check) => {
        const deadline = performance.now() + 12000;
        do {
          const result = check();
          if (result) return result;
          await new Promise((resolve) => setTimeout(resolve, 50));
        } while (performance.now() < deadline);
        throw new Error('Timed out waiting for ' + description);
      };
      const button = (root, label) => [...root.querySelectorAll('button')].find((item) => item.textContent.trim() === label);
      const click = (root, label) => {
        const control = button(root, label);
        expect(control && !control.disabled, 'Missing available button: ' + label);
        control.click();
      };
      const step = (heading) => until(heading, () => {
        const dialog = document.querySelector('.onb[role="dialog"]');
        return dialog?.querySelector('h1')?.textContent === heading && dialog;
      });
      const waitForBoard = () => until('onboarding to close on the board', () =>
        !document.querySelector('.onb, .app[inert]') && state.page === 'board');

      const cloudConnectors = state.cloudConnectors;
      try {
        const { settings } = await window.ots.initial();
        expect(settings.setupStep === 0 && settings.tourState === 'unseen', 'Expected a fresh onboarding profile');
        const welcome = await step('One board for every deadline.');
        expect(button(welcome, 'Skip setup'), 'Missing Skip setup on the welcome screen');

        click(welcome, 'Sync with my other computer');
        const joining = await step('Sync with your other computer');
        joining.querySelector('#onb-setup-code').value = 'not-a-code';
        click(joining, 'Connect');
        await until('a refused setup code', () => joining.querySelector('.form-error').textContent.startsWith('That is not a setup code.'));
        expect(!(await window.ots.initial()).settings.link.enabled, 'A refused code turned sync on');
        click(joining, 'Back');
        await step('One board for every deadline.');

        // Teams can be unavailable in CI. Render its Add row without configuring OAuth.
        if (!cloudConnectors.some(({ id, status }) => id === 'teams' && status !== 'unavailable')) {
          state.cloudConnectors = [...cloudConnectors.filter(({ id }) => id !== 'teams'), { id: 'teams', status: 'ready' }];
        }
        click(welcome, 'Get started');
        const connect = await step('Connect your courses');
        expect(button(connect, 'Continue') && !connect.querySelector('.skeleton'), 'Cached connector rows should be ready on entry');
        const groups = [...connect.querySelectorAll('.onb-group')];
        const titles = groups.map((group) => group.querySelector('h2').textContent);
        expect(titles.join(',') === 'Course sites,Calendars,Chat', 'Unexpected connector groups: ' + titles.join(','));
        const courseNames = [...groups[0].querySelectorAll('.onb-row-name')].map((name) => name.textContent);
        expect(courseNames.join(',') === 'Brightspace,Child’s Math,LON-CAPA', 'Unexpected course sites: ' + courseNames.join(','));
        for (const group of groups) {
          for (const row of group.querySelectorAll('.onb-row')) {
            expect(button(row, 'Add'), 'Missing Add for ' + row.querySelector('.onb-row-name').textContent);
          }
        }
        click(connect, 'Skip for now');

        const prefs = await step('Before you start');
        for (const label of ['Notify me before work is due', 'Open at login']) {
          expect(prefs.querySelector('input[type="checkbox"][aria-label="' + label + '"]'), 'Missing preference switch: ' + label);
        }
        const theme = prefs.querySelector('[role="group"][aria-label="Theme"]');
        expect(theme && ['System', 'Light', 'Dark'].every((label) => button(theme, label)), 'Missing theme choices');
        expect(button(prefs, 'Back'), 'Missing Back on the preferences screen');
        click(prefs, 'Finish');
        await waitForBoard();
        expect((await window.ots.initial()).settings.setupStep === 6, 'Onboarding completion was not saved');

        const offer = await until('tour offer', () => document.querySelector('dialog.tour-offer[open]'));
        click(offer, 'Not now');
        await until('tour dismissal to save', () => !offer.isConnected && state.settings.tourState === 'skipped');
        expect((await window.ots.initial()).settings.tourState === 'skipped', 'Tour dismissal was not saved');
        document.querySelector('.tour-completion:popover-open')?.hidePopover();

        const connected = state.settings;
        const enabled = { ...connected.enabled, avenue: false, childsmath: false, loncapa: false };
        for (const sync of [false, true]) {
          state.settings = { ...connected, enabled, link: { ...connected.link, enabled: sync } };
          renderSettings();
          expect(document.getElementById('board-setup').hidden === sync, 'Connect a course app should show only when sync is off');
        }

        // The raw IPC save returns settings without updating the renderer.
        state.settings = await window.ots.save({ setupStep: 1 });
        renderSettings();
        const resume = document.getElementById('board-connect');
        expect(resume.textContent === 'Resume setup', 'Missing Resume setup on the board');
        resume.click();
        const resumed = await step('Connect your courses');
        await until('resumed connector rows', () => button(resumed, 'Skip for now'));
        click(resumed, 'Skip for now');
        click(await step('Before you start'), 'Finish');
        await waitForBoard();
        expect((await window.ots.initial()).settings.setupStep === 6, 'Resumed onboarding completion was not saved');
        expect(!document.querySelector('.tour-offer[open]'), 'Tour offer reopened after dismissal');
        return null;
      } catch (error) {
        return error.message;
      } finally {
        state.cloudConnectors = cloudConnectors;
      }
    })()`);
    if (onboarding) throw new Error('onboarding flow: ' + onboarding);

    const chrome = await run('Activity fallback and tour', `(async () => {
      showPage('settings');
      location.hash = 'activity';
      await new Promise((resolve) => setTimeout(resolve, 120));
      const fallback = state.page === 'board' && location.hash === '#board'
        && document.querySelector('[data-page="activity"]').hidden && document.querySelector('[data-view="activity"]').hidden;
      showPage('settings');
      showPage('activity');
      const direct = state.page === 'board';
      window.tour.replay();
      const coach = document.querySelector('.tour-coach[open]');
      const top = coach?.getBoundingClientRect().top;
      const entrance = coach?.querySelector('.tour-popover.up') !== null;
      const steps = [];
      for (let i = 0; coach?.open && i < 5; i += 1) {
        const count = coach.querySelector('.tour-step-count').textContent;
        steps.push(count);
        coach.querySelector('.tour-primary').click();
        if (count.startsWith('Step 4') && count.endsWith(' of 4')) break;
      }
      const completion = document.querySelector('.tour-completion.up:popover-open');
      completion?.hidePopover();
      return { fallback, direct, top, steps, entrance, completion: !!completion };
    })()`);
    if (!chrome.fallback || !chrome.direct || !chrome.entrance || !chrome.completion || chrome.top !== 30 || chrome.steps.join() !== 'Step 1 of 4,Step 2 of 4,Step 3 of 4,Step 4 of 4') {
      failures.push(`Activity fallback or tour: ${JSON.stringify(chrome)}`);
    }

    const entry = await run('Board and Settings entry animation', `(async () => {
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      showPage('settings');
      const settingsEntry = !!document.querySelector('[data-view="settings"].screen-in');
      const board = document.querySelector('[data-page="board"]');
      board.focus();
      board.click();
      const page = document.querySelector('[data-view="board"]');
      const boardEntry = page.classList.contains('screen-in');
      const skeleton = !!page.querySelector('.skeleton');
      const reveal = !!page.querySelector('.board-entry-up');
      await new Promise((resolve) => setTimeout(resolve, 700));
      renderBoard();
      renderNotices();
      showPage('board');
      const replayed = page.classList.contains('screen-in') || !!page.querySelector('.board-entry-up');
      return { reduced, settingsEntry, boardEntry, skeleton, reveal, replayed, focus: document.activeElement === board };
    })()`);
    if (entry.settingsEntry === entry.reduced || entry.boardEntry === entry.reduced
      || entry.reveal === entry.reduced || entry.skeleton || entry.replayed || !entry.focus) {
      failures.push(`Board and Settings entry animation: ${JSON.stringify(entry)}`);
    }

    const recovery = await run('paused sign-in actions', `(() => {
      renderStatus(${SAMPLE_SITES});
      const banner = document.getElementById('signin-banner');
      banner.querySelector('[aria-label="Update password for LON-CAPA"]')?.click();
      const dialog = document.getElementById('credential-dialog');
      const opened = dialog.open && dialog.getBoundingClientRect().top >= 30;
      if (dialog.open) dialog.close();
      const settings = state.settings;
      try {
        state.settings = { ...settings, enabled: { ...settings.enabled, loncapa: true } };
        showPage('settings');
        showSection('connectors');
        const row = document.querySelector('[data-connector="loncapa"]');
        return { opened, reason: banner.textContent.includes('Automatic sign-in paused.') && banner.textContent.includes('did not accept'),
          settings: row?.textContent.includes('Automatic sign-in paused.') && row?.querySelector('button')?.textContent === 'Update password' };
      } finally {
        state.settings = settings;
        renderConnectors();
      }
    })()`);
    if (!recovery.opened || !recovery.reason || !recovery.settings) failures.push(`paused sign-in actions: ${JSON.stringify(recovery)}`);

    const signinScript = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'signin-panel.js'), 'utf8');
    const retry = await run('interactive password rejection', `(async () => {
      const container = document.createElement('div');
      document.body.append(container);
      let receive;
      let opens = 0;
      const mockWindow = {
        tickets: window.tickets,
        loading: window.loading,
        ots: {
          signInOpen: async () => ({ attempt: String(++opens) }),
          signInCancel: async () => {},
          onSignInStep: (callback) => { receive = callback; return () => {}; },
        },
      };
      ((window) => {
        ${signinScript}
      })(mockWindow);
      const panel = mockWindow.signinPanel.mount(container, { site: 'avenue' });
      try {
        const email = 'demo@example.invalid';
        const send = (step, stepId, extra) => receive({ site: 'avenue', attempt: String(opens), step, stepId, ...extra });
        await new Promise((resolve) => setTimeout(resolve, 150));
        const waiting = !!container.querySelector('.signin-panel[aria-busy="true"] .signin-placeholder');
        container.querySelector('.signin-back').focus();
        send('password', 1, { email });
        send('failed', 2, { email, field: 'password', error: 'This password was refused.', recoverable: true });
        const failedField = container.querySelector('.signin-fields.shake input[aria-invalid="true"]');
        const tryAgain = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Try again');
        const feedback = !!failedField && container.textContent.includes('This password was refused.') && document.activeElement === tryAgain;
        tryAgain?.click();
        await Promise.resolve();
        send('email', 1);
        return { waiting, feedback, retained: opens === 2 && container.querySelector('input')?.value === email };
      } finally { panel.destroy(); container.remove(); }
    })()`);
    if (!retry.waiting || !retry.feedback || !retry.retained) failures.push(`interactive password rejection: ${JSON.stringify(retry)}`);

    const school = await run('choose a school', `(async () => {
      const container = document.createElement('div');
      document.body.append(container);
      const asked = [];
      const cancelled = [];
      let connection;
      let done = 0;
      const mockWindow = {
        tickets: window.tickets,
        loading: window.loading,
        ots: {
          brightspaceSchool: async (address) => { asked.push(address); if (address === 'canvas.edu') throw new Error('canvas.edu is not a Brightspace site.'); },
          signInOpen: async () => ({ ownPages: true }),
          connect: () => new Promise((resolve, reject) => { connection = { resolve, reject }; }),
          signInCancel: async (site, attempt) => { cancelled.push([site, attempt === undefined]); },
          onSignInStep: () => () => {},
        },
      };
      ((window) => {
        ${signinScript}
      })(mockWindow);
      const tick = () => new Promise((resolve) => setTimeout(resolve, 400));
      const submit = async (address) => { container.querySelector('input').value = address; container.querySelector('form').requestSubmit(); await tick(); };
      const mount = () => mockWindow.signinPanel.mount(container, { site: 'avenue', school: 'old.school.edu', onDone: () => { done += 1; } });
      let panel = mount();
      try {
        const prefilled = container.querySelector('input').value === 'old.school.edu';
        await submit('canvas.edu');
        const refused = container.textContent.includes('canvas.edu is not a Brightspace site.') && !container.querySelector('input').readOnly;
        await submit('learn.school.edu');
        const waiting = container.textContent.includes('opened in a new window') && !!connection;
        connection.reject(new Error('The sign-in window closed.'));
        await tick();
        const failed = container.textContent.includes('The sign-in window closed.');
        [...container.querySelectorAll('button')].find((button) => button.textContent === 'Try again').click();
        await tick();
        connection.resolve({});
        await tick();
        panel = mount();
        await submit('learn.school.edu');
        panel.cancel();
        return { prefilled, refused, waiting, failed, done, asked: asked.join(), cancelled: JSON.stringify(cancelled) };
      } finally { panel.destroy(); container.remove(); }
    })()`);
    if (!school.prefilled || !school.refused || !school.waiting || !school.failed || school.done !== 1
      || school.asked !== 'canvas.edu,learn.school.edu,learn.school.edu' || school.cancelled !== '[["avenue",true]]') failures.push(`choose a school: ${JSON.stringify(school)}`);

    const courseChooser = await run('course chooser', `(() => {
      showCourses();
      const dialog = document.getElementById('setup-dialog');
      const title = dialog.open && document.getElementById('setup-title').textContent;
      dialog.close();
      return title;
    })()`);
    if (courseChooser !== 'Choose your courses') failures.push(`course chooser: ${courseChooser}`);
    for (const [width, height] of SIZES) {
      window.setContentSize(width, height);
      for (const page of PAGES) {
        const result = await run(`${width}px ${page} layout`, `(async () => {
          location.hash = '${page}';
          await new Promise((resolve) => setTimeout(resolve, 120));
          const visible = [...document.querySelectorAll('[data-view]')].filter((section) => !section.hidden).map((section) => section.dataset.view);
          const banner = document.getElementById('signin-banner');
          const bar = document.querySelector('.window-bar');
          const shell = document.querySelector('.app').getBoundingClientRect();
          return {
            visible, overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            globalBanner: banner.parentElement.id === 'app-main',
            fits: bar.getBoundingClientRect().height === 30 && shell.top === 30 && shell.bottom === window.innerHeight
              && ['app-region', '-webkit-app-region'].some((property) => getComputedStyle(bar).getPropertyValue(property) === 'drag'),
          };
        })()`);
        if (result.visible.length !== 1 || result.visible[0] !== page) failures.push(`${width}px ${page}: shows ${result.visible.join(',') || 'nothing'}`);
        if (result.overflow) failures.push(`${width}px ${page}: horizontal overflow`);
        if (!result.globalBanner) failures.push(`${page}: sign-in prompt is not global`);
        if (!result.fits) failures.push(`${width}px ${page}: window bar or app shell size is wrong`);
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
        const result = await run(`${width}px settings/${section}`, `(async () => {
          showPage('settings');
          document.querySelector('.settings-nav [data-section="${section}"]').click();
          await new Promise((resolve) => setTimeout(resolve, 80));
          const shown = [...document.querySelectorAll('[data-settings-section]:not([hidden])')].map((group) => group.dataset.settingsSection);
          return { shown, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
        })()`);
        if (result.shown.length !== 1 || result.shown[0] !== section) failures.push(`${width}px settings/${section}: shows ${result.shown.join(',') || 'nothing'}`);
        if (result.overflow) failures.push(`${width}px settings/${section}: horizontal overflow`);
        if (process.env.OTS_CAPTURE) {
          const image = await window.webContents.capturePage();
          require('node:fs').writeFileSync(require('node:path').join(process.env.OTS_CAPTURE, `settings-${section}-${width}.png`), image.toPNG());
        }
      }
    }
    // Notices link to their source and preserve the text in legacy notices.
    const notice = await run('notice links', `(() => {
      renderNotices([
        { id: 'n1', course: 'MATH 1ZA3', title: 'Midterm room change', summary: 'The room moved.', readFull: false, url: 'https://avenue.cllmcmaster.ca/d2l/le/news/1/2/view', status: 'unread', summaryBy: 'text' },
        { id: 'n2', course: 'PHYSICS 1D03', title: 'No link here', summary: 'Hello', readFull: true, url: null, status: 'read', priority: 'low', summaryBy: 'ai' },
      ]);
      const list = document.getElementById('list-notices');
      return { links: list.querySelectorAll('.title-link').length, open: [...list.querySelectorAll('button')].filter((b) => b.textContent === 'Open on Brightspace').length, legacyText: list.textContent.includes('Hello'), marks: list.querySelectorAll('.summary-by').length };
    })()`);
    if (notice.links !== 1 || notice.open !== 1 || !notice.legacyText || notice.marks) failures.push(`notice links: ${JSON.stringify(notice)}`);
    const noticeStore = openNotices(path.join(app.getPath('userData'), 'notices.db'));
    try {
      noticeStore.upsertFromSource({ sourceKey: 'smoke:unread', course: 'Fixture A', title: 'New notice' });
      const read = noticeStore.upsertFromSource({ sourceKey: 'smoke:read', course: 'Fixture B', title: 'Read notice' }).notice;
      noticeStore.markRead(read.id);
    } finally { noticeStore.close(); }
    const clear = await run('Clear all notices', `(async () => {
      showPage('board', { animate: false });
      renderNotices((await window.ots.initial()).notices);
      const button = document.getElementById('notices-clear');
      const available = !button.hidden && button.getAttribute('aria-label') === 'Dismiss all notices';
      button.focus();
      button.click();
      for (let i = 0; !button.hidden && i < 50; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
      return { available, cleared: button.hidden && (await window.ots.initial()).notices.length === 0,
        focus: document.activeElement.id === 'col-notices' };
    })()`);
    if (!clear.available || !clear.cleared || !clear.focus) failures.push(`Clear all notices: ${JSON.stringify(clear)}`);
    // Activity displays only student-facing events.
    const feed = await run('activity feed', `(() => {
      state.events = [];
      appendEvent({ id: 'a', time: Date.now(), message: 'Assignment 6 is due Thu.', kind: 'success', audience: 'user', category: 'new', course: 'PHYSICS 1D03' });
      appendEvent({ id: 'b', time: Date.now(), message: 'Brightspace: 3 of 5 courses are in scope.', kind: 'info', audience: 'detail' });
      appendEvent({ id: 'c', time: Date.now(), message: 'Old problem', audience: 'user', category: 'problem', kind: 'error' });
      appendEvent({ id: 'd', time: Date.now(), message: 'Old sign-in request', audience: 'user', category: 'needs-you', kind: 'error' });
      appendEvent({ id: 'e', time: Date.now(), message: 'Homework checked off on LON-CAPA.', audience: 'user', category: 'done' });
      const visible = () => document.getElementById('activity-log').querySelectorAll('.feed-row').length;
      const first = visible();
      return { first, heading: document.querySelector('.feed-day')?.textContent };
    })()`);
    if (feed.first !== 2 || feed.heading !== 'Today') failures.push(`activity feed: ${JSON.stringify(feed)}`);
    const obsolete = await run('obsolete controls', `['ai-features', 'ai-provider', 'downloads-avenue', 'course-root'].filter((id) => document.getElementById(id)).join(',')`);
    if (obsolete) failures.push(`obsolete controls: ${obsolete}`);
    // The dark theme: the same pages, with the page really dark and every piece of text readable.
    await run('save dark theme', `window.ots.save({ theme: 'dark' })`);
    window.setContentSize(1240, 900);
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Saving pushes the real status again, so the samples go back on for the contrast audit.
    await run('render dark sign-in samples', `renderStatus(${SAMPLE_SITES})`);
    const darkPage = await run('dark theme', `({ dark: matchMedia('(prefers-color-scheme: dark)').matches, background: getComputedStyle(document.body).backgroundColor, text: getComputedStyle(document.body).color })`);
    if (!darkPage.dark) failures.push('dark theme: the page does not report a dark colour scheme');
    // Settings is audited section by section, since only one is on screen at a time.
    const darkViews = PAGES.flatMap((page) => (page === 'settings' ? SETTINGS_SECTIONS.map((section) => [page, section]) : [[page, null]]));
    for (const [page, section] of darkViews) {
      await run(`navigate to dark ${page}`, `location.hash = '${page}'`);
      if (section) await run(`show dark settings/${section}`, `showSection('${section}')`);
      await new Promise((resolve) => setTimeout(resolve, 450));
      const name = section ? `${page}/${section}` : page;
      const weak = await run(`dark ${name} contrast`, CONTRAST_AUDIT);
      if (weak.length) failures.push(`dark ${name}: low contrast: ${weak.join(' | ')}`);
      if (process.env.OTS_CAPTURE) {
        const image = await window.webContents.capturePage();
        require('node:fs').writeFileSync(require('node:path').join(process.env.OTS_CAPTURE, `${section || page}-1240-dark.png`), image.toPNG());
      }
    }
    await run('restore system theme', `window.ots.save({ theme: 'system' })`);
    // The site pages are gone: an old link to one lands on the board.
    const fallback = await run('legacy site navigation', `(async () => { location.hash = 'avenue'; await new Promise((resolve) => setTimeout(resolve, 120)); return [...document.querySelectorAll('[data-view]')].filter((section) => !section.hidden).map((section) => section.dataset.view).join(','); })()`);
    if (fallback !== 'board') failures.push(`#avenue shows ${fallback}`);
    // An unknown site is refused by the main process.
    const refused = await run('unknown site sign-in', `window.ots.showSignIn('nowhere').then(() => 'accepted', (error) => error.message)`);
    if (refused !== 'Unknown site.') failures.push(`app:show-signin with a bad site: ${refused}`);
    // A real IPC round trip after the hash has changed.
    const saved = await run('save after navigation', `window.ots.save({}).then(() => 'ok', (error) => error.message)`);
    if (saved !== 'ok') failures.push(`save after navigation: ${saved}`);
    // Board round trip through the real IPC: add a card, see it in the right lane, finish it.
    const board = await run('board lanes', `(async () => {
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
    // Pasted tasks round trip: reject an invalid list, then add the same valid list twice through real IPC.
    const pasted = await run('paste tasks IPC', `(async () => {
      const list = [{ title: 'Pasted task', course: '', kind: 'other', dueAt: null }];
      const rejected = await window.ots.addCards([...list, { title: 'Invalid task', course: {} }]).then(() => false, () => true);
      const results = await Promise.all([window.ots.addCards(list), window.ots.addCards(list)]);
      const added = results.reduce((sum, result) => sum + result.added, 0);
      const skipped = results.reduce((sum, result) => sum + result.skipped, 0);
      return { rejected, added, skipped };
    })()`);
    if (!pasted.rejected || pasted.added !== 1 || pasted.skipped !== 1) failures.push(`paste tasks: ${JSON.stringify(pasted)}`);
    await run('calendar tickets', `(async () => {
      const find = (selector) => document.querySelector(selector);
      const expect = (ok, message) => { if (!ok) throw new Error(message); };
      const waitFor = async (ready, message) => {
        const until = performance.now() + 3000;
        while (!ready()) {
          expect(performance.now() < until, message);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      renderLink({ ...state.link, peers: [] });
      find('[data-page="calendar"]').click();
      await waitFor(() => !find('.calendar-page.screen-in'), 'Calendar did not finish entering');
      const today = window.calendarDates.key(new Date());
      const column = '.cal-week-day[data-date="' + today + '"]';
      expect(location.hash === '#calendar' && document.querySelectorAll('.cal-week-day').length === 7, 'Missing week');
      find('#cal-next').click();
      expect(!find(column), 'Next week did not advance');
      find('#cal-today').click();
      const titles = ['Calculus review', 'Circuit analysis', 'Design critique', 'Submit portfolio', 'Physics quiz', 'Team meeting'];
      await window.ots.addCards(titles.map((title, i) => ({
        title, course: i % 2 ? 'ENG 1P13' : 'MATH 1ZA3', dueAt: today + 'T' + (10 + i) + ':30',
      })));
      const target = () => [...document.querySelectorAll(column + ' .cal-stack .ticket')]
        .find((ticket) => ticket.querySelector('.ticket-title').textContent === titles[0]);
      await waitFor(target, 'Board updates did not reach the calendar');
      target().querySelector('.check-button').click();
      await waitFor(() => target()?.querySelector('.undo'), 'Finished ticket not shown');
      find('#cal-done').click();
      expect(!target() && find(column).textContent.includes(titles[1]), 'Show done did not hide just finished tickets');
      find('#cal-done').click();
      target().querySelector('.undo').click();
      await waitFor(() => target()?.querySelector('.check-button:not(.undo)'), 'Ticket not reopened');
      const filter = find('#cal-course');
      filter.value = 'ENG 1P13';
      filter.dispatchEvent(new Event('change'));
      expect(find('#course-filter').value === 'ENG 1P13' && !target() && find(column).textContent.includes(titles[1]), 'Course filters disagree');
      filter.value = '';
      filter.dispatchEvent(new Event('change'));
      const stack = () => find(column + ' .cal-stack');
      stack().scrollTop = 60;
      const offset = stack().scrollTop;
      const id = target().dataset.cardId;
      const ticket = '[data-card-id="' + id + '"]';
      await window.ots.editCard(id, { subtasks: [{ title: 'Check integrals', done: false }] }, state.cards.find((card) => card.id === id));
      await waitFor(() => target()?.querySelector('.subtasks input'), 'Live edit did not update the week');
      expect(offset > 0 && stack().scrollTop === offset && [...document.querySelectorAll('.cal-stack')]
        .every((list) => list === stack() || !list.scrollTop), 'Live edit lost the independent day scroll position');
      const other = find('.cal-week-day:not([data-date="' + today + '"])');
      other.querySelector('.cal-add').focus();
      other.querySelector('.cal-add').click();
      expect(find('#ticket-dialog').open && find('#add-due').value.startsWith(other.dataset.date + 'T'), 'Wrong day prefilled');
      find('#add-title').value = 'Outline proposal';
      find('#add-submit').click();
      await waitFor(() => !find('#ticket-dialog').open && find('.cal-week-day[data-date="' + other.dataset.date + '"]').textContent.includes('Outline proposal'), 'Missing new ticket');
      expect(document.activeElement.closest('.cal-week-day')?.dataset.date === other.dataset.date,
        'Day add lost keyboard focus to ' + (document.activeElement.id || document.activeElement.tagName));
      find('#cal-undated').click();
      expect(find('#cal-dialog').open && find('#cal-list').textContent.includes('Pasted task'), 'Missing undated ticket');
      const closed = new Promise((resolve) => find('#cal-dialog').addEventListener('close', resolve, { once: true }));
      find('#cal-close').click();
      await closed;
      find('#cal-today').click();
      find('[data-period="month"]').click();
      find('.cal-cell[tabindex="-1"]').focus();
      renderBoard();
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      expect(document.querySelectorAll('.cal-cell[tabindex="0"]').length === 1 &&
        document.activeElement.matches('.cal-cell[tabindex="0"]'), 'Month needs one focused tab stop after refresh: ' +
        [document.hasFocus(), document.activeElement.dataset.date, find('.cal-cell[tabindex="0"]')?.dataset.date].join(', '));
      const last = find('.cal-cell:last-child');
      const next = new Date(last.dataset.date + 'T12:00');
      next.setDate(next.getDate() + 1);
      last.focus();
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      expect(document.activeElement.dataset.date === window.calendarDates.key(next), 'Arrow skipped the next month');
      find('#cal-today').click();
      const cell = find('.cal-cell[data-date="' + today + '"]');
      expect(cell?.querySelector('.cal-more'), 'Missing overflow count');
      cell.click();
      expect(find('#cal-dialog').open && titles.every((title) => find('#cal-list').textContent.includes(title)), 'Incomplete day');
      const inDialog = () => find('#cal-list ' + ticket);
      inDialog().querySelector('.subtasks input').click();
      await waitFor(() => inDialog()?.textContent.includes('1/1 subtask'), 'Checklist did not update in day dialog');
      inDialog().querySelector('.edit-ticket').click();
      const later = window.calendarDates.move(new Date(), 'week', 3);
      find('#add-due').value = window.calendarDates.key(later) + 'T15:30';
      find('#add-submit').click();
      await waitFor(() => !find('#ticket-dialog').open && !inDialog(), 'Moved ticket stayed in day dialog');
      expect(find('#list-later ' + ticket + ' .subtasks input')?.checked, 'Board lost the new deadline or checklist');
      find('#cal-close').click();
      find('[data-period="year"]').click();
      const months = document.querySelectorAll('.cal-mini');
      expect(months.length === 12, 'Incomplete year');
      months[new Date().getMonth()].click();
      expect(find('.cal-cell[data-date="' + today + '"]'), 'Month did not open');
      find('#cal-today').click();
    })()`);
    // The limit stays on through the calendar layout and contrast checks below, so they cover its chip.
    const farAhead = await run('look-ahead limit', `(async () => {
      const find = (selector) => document.querySelector(selector);
      const until = async (ready, message) => {
        const end = performance.now() + 3000;
        while (!ready()) {
          if (performance.now() > end) throw new Error(message);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      const far = window.calendarDates.move(new Date(), 'month', 4);
      await window.ots.addCard({ title: 'Smoke far away', dueAt: far.toISOString() });
      const shown = () => find('#list-later').textContent.includes('Smoke far away');
      await until(shown, 'No limit should show everything');
      const limit = find('#look-ahead');
      limit.value = '2';
      limit.dispatchEvent(new Event('change', { bubbles: true }));
      await until(() => !shown(), 'The limit did not hide far work');
      const hidden = { near: find('#list-later').textContent.includes('Smoke later'), chip: find('#later-far').textContent, saved: (await window.ots.initial()).settings.lookAheadMonths };
      find('#later-far').click();
      const revealed = shown();
      find('#later-far').click();
      const again = !shown();
      window.ticketCalendar.render();
      return { ...hidden, revealed, again, calendar: !find('#cal-far').hidden };
    })()`);
    if (!farAhead.near || !/^After .+ 1$/.test(farAhead.chip) || farAhead.saved !== 2 || !farAhead.revealed || !farAhead.again || !farAhead.calendar) failures.push(`look-ahead limit: ${JSON.stringify(farAhead)}`);
    for (const [width, height] of SIZES) {
      window.setContentSize(width, height);
      const theme = width === 1240 ? 'light' : 'dark';
      await run('populated calendar theme', `window.ots.save({ theme: '${theme}' })`);
      // Wait for the rail and button colour transitions before measuring text contrast.
      await new Promise((resolve) => setTimeout(resolve, 300));
      for (const view of ['week', 'month', 'year']) {
        const name = `calendar-${view}-${width}`;
        const overflow = await run(name, `(async () => {
          document.querySelector('[data-period="${view}"]').click();
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const main = document.getElementById('app-main');
          const body = document.getElementById('cal-body');
          return main.scrollWidth > main.clientWidth + 1
            || ('${view}' !== 'week' && body.scrollWidth > body.clientWidth + 1)
            || [...body.querySelectorAll('.cal-stack')].some((stack) => stack.scrollWidth > stack.clientWidth + 1);
        })()`);
        if (overflow) failures.push(`${name}: horizontal page overflow`);
        const weak = await run(`${name} contrast`, CONTRAST_AUDIT);
        if (weak.length) failures.push(`${name}: low contrast: ${weak.join(' | ')}`);
        if (process.env.OTS_CAPTURE) fs.writeFileSync(path.join(process.env.OTS_CAPTURE, name + '.png'), (await window.webContents.capturePage()).toPNG());
      }
    }
    window.setContentSize(1240, 900);
    await run('restore system theme after calendar', `window.ots.save({ theme: 'system' })`);
    await run('return to board', `showPage('board', { animate: false })`);
    // Real renderer, IPC, SQLite and board render. The smoke profile has no live calendars.
    const instant = await run('instant preview and add', `(async () => {
      const get = (id) => document.getElementById(id);
      const waitFor = async (ready) => {
        const until = performance.now() + 2000;
        while (!ready()) {
          if (performance.now() > until) throw new Error('Timed out waiting for preview or board');
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
      };
      const samples = [];
      for (let i = 1; i <= 12; i++) {
        get('add-menu-button').click();
        get('add-menu').querySelector('[data-action="describe"]').click();
        const draft = get('import-text');
        const preview = get('import-preview');
        const title = 'Practice session ' + i;
        const start = performance.now();
        draft.value = title + ' tomorrow at 4pm' + (i === 1 ? ' and physics lab Friday at noon' : '');
        draft.dispatchEvent(new Event('input'));
        await waitFor(() => !get('import-submit').disabled && preview.textContent.includes(title));
        if (i === 1) {
          if (preview.children.length !== 2 || preview.textContent.includes('No date')) throw new Error('Missed date or task');
          preview.lastElementChild.lastElementChild.click();
          if (preview.children.length !== 1) throw new Error('Remove did not update preview');
        }
        const ready = performance.now();
        get('import-submit').click();
        await waitFor(() => !get('import-dialog').open && [...get('list-week').querySelectorAll('.ticket-title')].some((node) => node.textContent === title));
        samples.push([Math.round(ready - start), Math.round(performance.now() - ready)]);
      }
      get('add-menu-button').click();
      get('add-menu').querySelector('[data-action="describe"]').click();
      const start = performance.now();
      const draft = get('import-text');
      draft.value = Array.from({ length: 50 }, (_, i) => 'Lab ' + (i + 1) + ' tomorrow at 10am').join('\\n');
      draft.dispatchEvent(new Event('input'));
      await waitFor(() => get('import-preview').children.length === 50 && !get('import-submit').disabled);
      const ready = performance.now();
      get('import-submit').click();
      await waitFor(() => !get('import-dialog').open && [...get('list-week').querySelectorAll('.ticket-title')].filter((n) => n.textContent.startsWith('Lab ')).length === 50);
      const batch = [Math.round(ready - start), Math.round(performance.now() - ready)];
      get('add-menu-button').click();
      get('add-menu').querySelector('[data-action="fill"]').click();
      get('add-title').value = 'Manual event';
      const manualStart = performance.now();
      get('add-submit').click();
      await waitFor(() => get('add-card').hidden && get('list-week').textContent.includes('Manual event'));
      return { samples, batch, manual: Math.round(performance.now() - manualStart) };
    })()`);
    console.log('Instant preview and board add (ms):', JSON.stringify(instant));
    await run('edit a ticket and manage subtasks through both Add options', `(async () => {
      const get = (id) => document.getElementById(id);
      const waitFor = async (ready, label) => {
        const until = performance.now() + 3000;
        while (!ready()) {
          if (performance.now() > until) throw new Error(label + ': ' + get('ticket-error').textContent);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      const choose = (action) => {
        get('add-menu-button').click();
        get('add-menu').querySelector('[data-action="' + action + '"]').click();
      };
      const addStep = (title) => {
        get('add-subtask').click();
        document.activeElement.value = title;
      };
      const saved = () => !get('ticket-dialog').open;
      choose('fill');
      get('add-title').value = 'Study plan';
      get('add-course').value = 'Calc';
      get('add-kind').value = 'exam';
      addStep('Review');
      addStep('Practice');
      get('add-submit').click();
      await waitFor(saved, 'manual save');
      const find = (name) => [...document.querySelectorAll('.ticket-title')].find((node) => node.textContent === name)?.closest('.ticket');
      const id = find('Study plan').dataset.cardId;
      const card = () => document.querySelector('[data-card-id="' + id + '"]');
      card().querySelector('.subtasks input').click();
      await waitFor(() => card().textContent.includes('1/2 subtasks'), 'toggle');
      card().querySelector('.edit-ticket').click();
      if (get('add-kind').value !== 'exam' || get('add-course').value !== 'Calc') throw new Error('Missing ticket fields');
      get('add-title').value = 'Final plan';
      get('add-due').value = '2080-01-02T16:30';
      get('subtask-list').children[0].children[1].value = 'Review notes';
      get('subtask-list').children[1].querySelector('button').click();
      get('add-submit').click();
      await waitFor(saved, 'edit save');
      if (!get('list-later').contains(card()) || !card().textContent.includes('Review notes') ||
          !card().querySelector('.subtasks input').checked || card().querySelectorAll('.subtasks input').length !== 1) throw new Error('Edit lost steps or lane');
      card().querySelector('.edit-ticket').click();
      if (get('add-due').value !== '2080-01-02T16:30') throw new Error('Local deadline changed');
      get('add-title').value = 'Discard';
      get('add-cancel').click();
      if (card() !== find('Final plan')) throw new Error('Cancel changed ticket');
      choose('describe');
      const draft = get('import-text');
      draft.value = 'Lab report tomorrow\\n  - [x] Measure\\n  - Draft';
      draft.dispatchEvent(new Event('input'));
      const preview = get('import-preview');
      await waitFor(() => preview.querySelectorAll('.preview-subtask').length === 2, 'parse steps');
      if (preview.children.length !== 1) throw new Error('Subtasks became separate tickets');
      preview.querySelector('.preview-edit').click();
      get('add-title').value = 'Edited lab report';
      addStep('Submit');
      get('add-submit').click();
      draft.value += '\\nCall Robin';
      draft.dispatchEvent(new Event('input'));
      await waitFor(() => preview.children.length === 2 && preview.textContent.includes('Edited lab report'), 'preview edits');
      get('import-submit').click();
      await waitFor(() => find('Edited lab report')?.textContent.includes('1/3 subtasks'), 'import save');
      const cards = (await window.ots.initial()).cards;
      const plan = cards.find((item) => item.id === id);
      if (plan.status !== 'todo' || plan.title !== 'Final plan' || plan.subtasks.length !== 1 ||
          plan.subtasks[0].done !== true || cards.some((item) => item.title === 'Discard')) throw new Error('Bad saved ticket');
    })()`);
    const selection = await run('Describe it has no model picker', `(() => {
      const add = document.getElementById('add-menu-button');
      const menu = document.getElementById('add-menu');
      const dialog = document.getElementById('import-dialog');
      add.click();
      const menuShown = !menu.hidden;
      const labels = [...menu.querySelectorAll('.add-menu-title')].map(({ textContent }) => textContent);
      menu.querySelector('[data-action="fill"]').click();
      const manual = document.getElementById('add-card');
      const manualOpened = !manual.hidden && menu.hidden;
      document.getElementById('add-cancel').click();
      const manualClosed = manual.hidden;
      add.click();
      menu.querySelector('[data-action="describe"]').click();
      const opened = dialog.open && menu.hidden && document.activeElement === document.getElementById('import-text');
      const localOnly = !dialog.querySelector('select') && !dialog.textContent.includes('Read with');
      document.getElementById('import-close').click();
      return { menuShown, labels, manualOpened, manualClosed, opened, localOnly, closed: !dialog.open };
    })()`);
    if (!selection.menuShown || selection.labels.join(',') !== 'Describe it,Fill it in' || !selection.manualOpened || !selection.manualClosed || !selection.opened || !selection.localOnly || !selection.closed) failures.push(`Add menu and forms: ${JSON.stringify(selection)}`);
    // The Mac hides the power preference.
    const computer = await run('computer settings rows', `(async () => {
      const ids = ['keep-awake', 'connected-list', 'settings-connectors'];
      const missing = ids.filter((id) => !document.getElementById(id));
      const isMac = navigator.userAgent.includes('Mac');
      const awake = document.getElementById('keep-awake')?.closest('.row');
      return { missing, awakeHidden: awake && getComputedStyle(awake).display === 'none', isMac };
    })()`);
    if (computer.missing.length) failures.push(`settings rows missing ${computer.missing.join(',')}`);
    if (computer.awakeHidden !== computer.isMac) failures.push(`not-mac rows: ${JSON.stringify(computer)}`);
    const expectedProviders = [
      { id: 'avenue', name: 'Brightspace', group: 'Course sites' },
      { id: 'google', name: 'Google Calendar', group: 'Calendars' },
      { id: 'outlook', name: 'Outlook Calendar', group: 'Calendars' },
      { id: 'teams', name: 'Microsoft Teams', group: 'Chat' },
    ];
    const catalogue = await run('connector settings', `(async () => {
      const cloudConnectors = state.cloudConnectors;
      // Render the supported providers even when the build has no OAuth client IDs.
      const ids = ${JSON.stringify(expectedProviders.map(({ id }) => id))};
      const providers = ids.filter((id) => id !== 'avenue');
      state.cloudConnectors = [
        ...cloudConnectors.filter(({ id }) => !providers.includes(id)),
        ...providers.map((id) => ({ id, status: 'ready', selection: [] })),
      ];
      try {
        showPage('settings');
        document.querySelector('.settings-nav [data-section="connectors"]').click();
        const section = document.getElementById('settings-connectors');
        const renderedRows = () => [...section.querySelectorAll('[data-connector]')];
        const deadline = performance.now() + 3000;
        let rows = renderedRows();
        while (!ids.every((id) => rows.some((row) => row.dataset.connector === id)) && performance.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          rows = renderedRows();
        }
        const groups = [...section.querySelectorAll('.settings-connector-group')];
        const offers = rows.map((row) => ({
          id: row.dataset.connector,
          // The label also contains a small status element after the name.
          name: row.querySelector('.row-name')?.firstChild?.textContent.trim(),
          group: row.closest('.settings-connector-group')?.querySelector('h2')?.textContent,
          action: row.querySelector('button')?.getAttribute('aria-label'),
        }));
        return {
          shown: !section.closest('[hidden]'),
          headings: groups.map((group) => group.querySelector('h2').textContent),
          names: offers.map(({ name }) => name),
          offers,
          oldPanels: document.querySelectorAll('[data-settings-section="accounts"], [data-settings-section="sources"], [data-section="accounts"], [data-section="sources"], #ai-model').length,
        };
      } finally {
        state.cloudConnectors = cloudConnectors;
        renderConnectors();
      }
    })()`);
    if (!catalogue.shown || catalogue.headings.join(',') !== 'Course sites,Calendars,Chat' || catalogue.oldPanels) failures.push(`connector settings: ${JSON.stringify(catalogue)}`);
    for (const { id, name, group } of expectedProviders) {
      const offer = catalogue.offers.find((row) => row.id === id);
      if (offer?.name !== name || offer.group !== group || offer.action !== `Add ${name}`) {
        failures.push(`connector settings: expected Add ${name} in ${group}. Found ${JSON.stringify(offer ?? null)}, names ${JSON.stringify(catalogue.names)}`);
      }
    }

    // Course calendars: a sample connection, since the smoke profile has none. Clicking its switch reaches the real
    // service, which refuses without a calendar, so the switch must go back.
    for (const theme of ['light', 'dark']) {
      for (const [width, height] of SIZES) {
        window.setContentSize(width, height);
        const name = `manage-calendar-${width}-${theme}`;
        await run(`${name} theme`, `window.ots.save({ theme: '${theme}' })`);
        const manage = await run(name, `(async () => {
          const cloudConnectors = state.cloudConnectors;
          const open = async (byCourse) => {
            document.getElementById('manage-dialog').close();
            state.cloudConnectors = [...cloudConnectors.filter(({ id }) => id !== 'icloud'),
              { id: 'icloud', name: 'Apple Calendar · iCloud', status: 'connected', selection: [{ id: 'sample', name: 'OnTheSamePage' }], byCourse }];
            renderConnectors();
            document.querySelector('[data-connector="icloud"] button').click();
            await new Promise((resolve) => setTimeout(resolve, 50));
            return document.querySelector('#manage-content [aria-label="A calendar for each course"]');
          };
          showPage('settings');
          showSection('connectors');
          const off = await open(false);
          const wasOff = off?.checked === false;
          off?.click();
          const until = performance.now() + 2000;
          while ((off?.checked || off?.disabled) && performance.now() < until) await new Promise((resolve) => setTimeout(resolve, 20));
          const reverted = off?.checked === false && !off.disabled;
          const on = await open(true);
          state.cloudConnectors = cloudConnectors;
          await new Promise((resolve) => setTimeout(resolve, 600));
          const content = document.getElementById('manage-content');
          return { wasOff, reverted, on: on?.checked, detail: content.querySelector('.connector-status-text').textContent, fits: content.scrollWidth <= content.clientWidth + 1 };
        })()`);
        if (!manage.wasOff || !manage.reverted || !manage.on || !manage.fits || manage.detail !== 'Writing events to course calendars and OnTheSamePage') failures.push(`${name}: ${JSON.stringify(manage)}`);
        const weak = await run(`${name} contrast`, CONTRAST_AUDIT);
        if (weak.length) failures.push(`${name}: low contrast: ${weak.join(' | ')}`);
        if (process.env.OTS_CAPTURE) fs.writeFileSync(path.join(process.env.OTS_CAPTURE, `${name}.png`), (await window.webContents.capturePage()).toPNG());
        await run(`${name} close`, `document.getElementById('manage-dialog').close(); renderConnectors()`);
      }
    }
    await run('restore system theme after connectors', `window.ots.save({ theme: 'system' })`);

    // The menu bar window: Describe it alone, inside the screen, adding to the same board.
    const describe = showDescribe({ x: 0, y: 0, width: 30, height: 24 });
    const place = describe.getBounds();
    const { workArea } = screen.getDisplayMatching(place);
    if (place.x < workArea.x || place.y < workArea.y || place.y + place.height > workArea.y + workArea.height) failures.push(`menu bar window is off the screen: ${JSON.stringify(place)}`);
    const alone = await describe.webContents.executeJavaScript(`(async () => {
      const get = (id) => document.getElementById(id);
      const until = async (check) => { for (let i = 0; i < 100 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 50)); return Boolean(check()); };
      const opened = await until(() => get('import-dialog').open);
      const onlyDialog = getComputedStyle(document.querySelector('.app')).display === 'none';
      get('import-text').value = 'Menu bar lab report tomorrow at 5pm';
      get('import-text').dispatchEvent(new Event('input'));
      const previewed = await until(() => !get('import-submit').disabled);
      const button = get('import-submit').getBoundingClientRect();
      const fits = document.documentElement.scrollWidth <= innerWidth && button.bottom <= innerHeight;
      get('import-submit').click();
      const ready = await until(() => get('import-dialog').open && !get('import-text').value && !get('toast').hidden);
      return { opened, onlyDialog, previewed, fits, ready, toast: get('toast').textContent };
    })()`, true);
    if (!alone.opened || !alone.onlyDialog || !alone.previewed || !alone.fits || !alone.ready || alone.toast !== 'Added 1 ticket.') failures.push(`menu bar window: ${JSON.stringify(alone)}`);
    const onBoard = await run('menu bar ticket', `window.ots.initial().then(({ cards }) => cards.some((card) => /menu bar lab report/i.test(card.title) && card.dueAt))`);
    if (!onBoard) failures.push('the menu bar ticket is not on the board');
  } catch (error) {
    failures.push(error.message);
  }
  if (failures.length) { process.stderr.write(`Smoke test failed:\n${failures.join('\n')}\n`); app.exit(1); return; }
  process.stdout.write(`Smoke test passed: ${PAGES.length} pages at ${SIZES.length} sizes.\n`);
  app.exit(0);
};
