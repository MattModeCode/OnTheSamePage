'use strict';

const SETTINGS_SECTIONS = ['connectors', 'notifications', 'devices', 'general'];

// ---- Link (settings) ----

const LINK_LABELS = { off: 'Off', starting: 'Starting', ok: 'On', 'no-token': 'Needs a GitHub token', auth: 'GitHub did not accept the token' };
const SEEN_FORMAT = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };

function peerRow(peer) {
  const row = el('div', 'link-peer');
  row.append(el('strong', '', peer.name), el('span', '', peer.lastSeenAt ? `Seen ${new Date(peer.lastSeenAt).toLocaleString([], SEEN_FORMAT)}` : 'Not seen yet'));
  if (peer.clockWarning) {
    const warning = el('span', 'link-peer-warning', `${peer.clockWarning}. Set its date and time automatically.`);
    warning.setAttribute('role', 'status');
    row.append(warning);
  }
  return row;
}

function renderLink(link = state.link) {
  state.link = link;
  $('link-state').textContent = LINK_LABELS[link.state] || link.lastError || 'Could not sync';
  $('link-token-saved').hidden = !link.hasToken;
  $('link-token-remove').hidden = !link.hasToken;
  $('link-token').hidden = $('link-token-save').hidden = link.hasToken;
  $('link-copy-code').hidden = !(link.enabled && link.hasToken);
  const rows = link.peers.map(peerRow);
  if (!rows.length) {
    const empty = el('div', 'link-peer');
    empty.append(el('span', '', 'No other devices yet'));
    rows.push(empty);
  }
  $('link-peers').replaceChildren(...rows);
  renderStatus();
}

function showCheck(message, failed) {
  const result = $('link-check-result');
  result.textContent = message;
  result.className = failed ? 'error' : '';
}

async function saveLinkToken() {
  const field = $('link-token');
  if (!field.value.trim()) { field.focus(); return; }
  try {
    renderLink(await api.saveLinkToken(field.value));
    field.value = '';
    toast('Token saved');
  } catch (error) { field.value = ''; showCheck(error.message, true); }
}

async function copySetupCode() {
  await api.copySetupCode();
  toast('Setup code copied. Treat it like a password.');
}

async function checkLink() {
  showCheck('Checking', false);
  try {
    const { outcome, message } = await api.checkLink($('link-repo').value);
    showCheck(message, outcome !== 'ok');
  } catch (error) { showCheck(error.message, true); }
}

const UNITS = [['days', 1440], ['hours', 60], ['minutes', 1]];
// The largest unit that divides the time evenly, so 1440 reads as 1 day and 90 as 90 minutes.
function splitMinutes(minutes) {
  const [unit, size] = UNITS.find(([, size]) => minutes % size === 0) || UNITS[2];
  return { value: minutes / size, unit };
}
const joinMinutes = (value, unit) => Math.round(Number(value) * (UNITS.find(([name]) => name === unit)?.[1] ?? 1));

function renderNotifications() {
  const { notifications } = state.settings;
  $('notify-enabled').checked = notifications.enabled;
  notifications.offsets.forEach((offset, index) => {
    const { value, unit } = splitMinutes(offset.minutes);
    $(`notify-${index}-value`).value = value;
    $(`notify-${index}-unit`).value = unit;
    $(`notify-${index}-enabled`).checked = offset.enabled;
  });
  $('notify-banner').hidden = notifications.enabled || notifications.firstAsked;
}

async function answerNotifyPrompt(enable) {
  const yes = $('notify-yes');
  const no = $('notify-no');
  yes.disabled = no.disabled = true;
  try {
    await loading.during(enable ? yes : no, async () => {
      await queueSettingsWrite(async () => {
        state.settings = await api.save({ notifications: { ...state.settings.notifications, enabled: enable, firstAsked: true } });
        if (!saveQueued) renderNotifications();
      });
      // The test notification is what makes the system ask for permission.
      if (enable) await api.testNotification();
    }, { label: 'Saving notification preference' });
  } catch (error) { toast(error.message, 'error'); }
  finally { yes.disabled = no.disabled = false; }
}

function showSection(section) {
  const target = SETTINGS_SECTIONS.includes(section) ? section : 'connectors';
  state.section = target;
  remember('ots.settingsSection', target);
  for (const group of document.querySelectorAll('[data-settings-section]')) group.hidden = group.dataset.settingsSection !== target;
  for (const item of document.querySelectorAll('.settings-nav [data-section]')) {
    if (item.dataset.section === target) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
  }
  if (target === 'connectors') renderConnectors();
}

function renderSettings() {
  const { settings } = state;
  const setupIncomplete = settings.setupStep < 6;
  // A computer that syncs gets its tickets from the others, so it needs no course app of its own.
  $('board-setup').hidden = !setupIncomplete && (settings.link.enabled || ['avenue', 'childsmath', 'loncapa'].some((id) => settings.enabled[id]));
  $('board-connect').textContent = setupIncomplete ? 'Resume setup' : 'Connect a course app';
  for (const section of document.querySelectorAll('.settings-load-content[inert]')) section.inert = false;
  if (saveQueued) return;
  $('launch-at-login').checked = settings.launchAtLogin;
  selectTheme(settings.theme);
  $('look-ahead').value = String(settings.lookAheadMonths);
  $('keep-awake').checked = settings.keepAwake;
  $('link-enabled').checked = settings.link.enabled;
  $('link-repo').value = settings.link.repo;
  $('link-name').value = settings.link.name;
  renderNotifications();
  renderBoard();
}

function selectTheme(theme) {
  for (const button of $('theme').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.theme === theme));
  }
}

function readSettingsForm() {
  return {
    notifications: {
      ...state.settings.notifications,
      enabled: $('notify-enabled').checked,
      offsets: state.settings.notifications.offsets.map((offset, index) => ({
        enabled: $(`notify-${index}-enabled`).checked,
        minutes: joinMinutes($(`notify-${index}-value`).value, $(`notify-${index}-unit`).value),
      })),
    },
    launchAtLogin: $('launch-at-login').checked, theme: $('theme').querySelector('[aria-pressed="true"]').dataset.theme,
    lookAheadMonths: Number($('look-ahead').value),
    keepAwake: $('keep-awake').checked,
    link: { enabled: $('link-enabled').checked, repo: $('link-repo').value, name: $('link-name').value },
  };
}

function showSaved() {
  const note = $('settings-saved');
  note.textContent = 'Saved';
  clearTimeout(showSaved.timer);
  showSaved.timer = setTimeout(() => { note.textContent = ''; }, 1600);
}

// Most fields save on change. Account names, passwords and the token only on their own buttons,
// so a half-typed account never starts a sign-in.
// Saves run one at a time; each reads the form when it starts, so a burst of changes collapses into one.
let saveChain = Promise.resolve();
let saveQueued = false;

function queueSettingsWrite(write) {
  const save = saveChain.then(write);
  saveChain = save.catch(() => {});
  return save;
}

function saveFields() {
  if (saveQueued) return;
  saveQueued = true;
  void queueSettingsWrite(async () => {
    saveQueued = false;
    const error = $('settings-error');
    try {
      state.settings = await loading.during($('settings-saved'), () => api.save(readSettingsForm()), {
        label: 'Saving settings',
        placeholder: () => el('span', 'skeleton settings-save-skeleton'),
      });
      if (!saveQueued) {
        renderSettings();
        error.hidden = true;
        showSaved();
      }
    } catch (failure) {
      clearTimeout(showSaved.timer);
      $('settings-saved').textContent = '';
      error.textContent = `Couldn’t save settings. ${failure.message}`;
      error.hidden = false;
    }
  });
}

function bindSettings() {
  $('board-connect').addEventListener('click', () => {
    if (state.settings.setupStep < 6) { window.onboarding.run(); return; }
    showPage('settings');
    showSection('connectors');
    document.querySelector('.settings-nav [data-section="connectors"]').focus();
  });
  $('settings-form').addEventListener('submit', (event) => event.preventDefault());
  $('settings-form').addEventListener('change', (event) => {
    if (event.target.id !== 'link-token') saveFields();
  });
  for (const button of $('theme').querySelectorAll('button')) button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') === 'true' && $('settings-error').hidden) return;
    selectTheme(button.dataset.theme);
    saveFields();
  });
  $('settings-replay-tour').addEventListener('click', () => report(Promise.resolve().then(() => window.tour.replay())));
  $('link-token-save').addEventListener('click', saveLinkToken);
  $('link-token').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void saveLinkToken();
  });
  $('link-token-remove').addEventListener('click', () => api.removeLinkToken().then((link) => { renderLink(link); toast('Token removed'); }, (error) => toast(error.message, 'error')));
  $('link-check').addEventListener('click', checkLink);
  $('link-copy-code').addEventListener('click', () => report(copySetupCode()));
  $('link-token-page').addEventListener('click', () => report(api.openLinkTokenPage()));
  $('notify-test').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const { shown } = await loading.during(button, () => api.testNotification(), { label: 'Sending test' });
      if (!shown) toast('This computer cannot show notifications', 'error');
    } catch (error) { toast(error.message, 'error'); }
    finally { button.disabled = false; }
  });
  $('notify-open-os').addEventListener('click', () => report(api.openNotificationSettings()));
  $('notify-yes').addEventListener('click', () => void answerNotifyPrompt(true));
  $('notify-no').addEventListener('click', () => void answerNotifyPrompt(false));
  for (const item of document.querySelectorAll('.settings-nav [data-section]')) item.addEventListener('click', () => showSection(item.dataset.section));
  for (const id of ['settings-signin-dialog', 'credential-dialog', 'manage-dialog', 'setup-dialog', 'cloud-dialog']) {
    $(id).addEventListener('close', () => {
      if (!connectorInvoker || state.page !== 'settings' || state.section !== 'connectors') return;
      if (document.activeElement === document.body && !document.querySelector('dialog[open]')) focusConnector(connectorInvoker);
    });
  }
}

const SCHOOL_CONNECTORS = [
  ['avenue', 'Brightspace'],
  ['childsmath', 'Child’s Math'],
  ['loncapa', 'LON-CAPA'],
];

const applySettings = (patch) => writeSettings(() => api.save(patch));

function writeSettings(write) {
  return queueSettingsWrite(async () => {
    state.settings = await write();
    renderSettings();
    renderConnectors();
    showSaved();
  });
}

function renderCredentialProgress() {
  const progress = $('credential-progress');
  const id = progress.dataset.site;
  if (!id) return;
  const auth = state.sites.find((site) => site.id === id)?.auth;
  progress.textContent = auth?.state === 'waiting-mfa' && auth.detail
    ? auth.detail : 'Checking sign-in. Complete any approval on your phone.';
}

function connectSchoolWithCredentials(id, { update = false } = {}) {
  const dialog = $('credential-dialog');
  const form = $('credential-form');
  const password = $('credential-password');
  const username = $('credential-user');
  const error = $('credential-error');
  const progress = $('credential-progress');
  if (dialog.open) return Promise.resolve(null);
  const title = SCHOOL_CONNECTORS.find(([key]) => key === id)[1];
  $('credential-title').textContent = update ? `Update password for ${title}` : `Connect ${title}`;
  $('credential-submit').textContent = update ? 'Update password' : 'Connect';
  $('credential-user-label').textContent = id === 'loncapa' ? 'LON-CAPA username' : 'MacID';
  username.value = id === 'loncapa' ? state.settings.loncapaUser : state.settings.macId;
  password.value = '';
  password.removeAttribute('aria-invalid');
  error.hidden = true;
  progress.textContent = '';
  dialog.classList.remove('shake');
  dialog.showModal();
  return new Promise((resolve) => {
    const buttons = [...form.querySelectorAll('button')];
    let busy = false;
    async function connect(credentials) {
      if (busy) return;
      busy = true;
      buttons.forEach((button) => { button.disabled = true; });
      error.hidden = true;
      password.removeAttribute('aria-invalid');
      username.readOnly = password.readOnly = true;
      if (credentials) {
        progress.dataset.site = id;
        renderCredentialProgress();
      } else progress.textContent = 'Finish signing in with the provider.';
      try {
        const result = api.connect(id, credentials);
        if (credentials) delete credentials.password;
        password.value = '';
        const settings = await loading.during($('credential-submit'), () => result, { label: 'Checking sign-in' });
        resolve(settings);
        dialog.close();
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
        if (credentials) password.setAttribute('aria-invalid', 'true');
        window.addMenu.shake(dialog);
      } finally {
        busy = false;
        password.value = '';
        username.readOnly = password.readOnly = false;
        delete progress.dataset.site;
        progress.textContent = '';
        buttons.forEach((button) => { button.disabled = false; });
        if (dialog.open) password.focus();
      }
    }
    form.onsubmit = (event) => {
      event.preventDefault();
      void connect({ username: username.value, password: password.value, domain: state.settings.loncapaDomain });
    };
    $('credential-provider').onclick = () => { void connect(); };
    $('credential-cancel').onclick = () => dialog.close();
    dialog.oncancel = (event) => { if (busy) event.preventDefault(); };
    dialog.onclose = () => { password.value = ''; resolve(null); };
  });
}

async function updateSchoolPassword(id) {
  const settings = await connectSchoolWithCredentials(id, { update: true });
  if (settings) updateSchool(settings);
}

const plural = (amount, label) => `${amount} ${label}${amount === 1 ? '' : 's'}`;
const cloudConnected = (item) => ['needs-you', 'connected'].includes(item.status);
const hasMacCalendar = () => state.platform === 'darwin';
// Another school's Brightspace takes no password from the app, so it has no saved password to manage.
const usesMcMasterSignIn = (id) => id !== 'avenue' || state.settings.brightspaceHost === 'avenue.cllmcmaster.ca';

function updateSchool(settings, { saved = true } = {}) {
  state.settings = settings;
  renderSettings();
  renderConnectors();
  if (saved) showSaved();
}

async function finishInteractiveSignIn(id) {
  // The panel emits done after main saves the identity. Let older auto-saves settle, then
  // confirm the provider's session while leaving settings edits available.
  const pendingWrites = saveChain;
  await pendingWrites;
  let settings;
  try {
    settings = await api.connect(id, undefined, { interactive: true });
  } catch (error) {
    // The account name can be saved even if the subsequent connection check fails.
    await queueSettingsWrite(async () => {
      const initial = await api.initial().catch(() => null);
      if (initial) updateSchool(initial.settings, { saved: false });
    });
    throw error;
  }
  const editedDuringConnect = pendingWrites !== saveChain;
  return queueSettingsWrite(async () => {
    if (!editedDuringConnect) { updateSchool(settings); return; }
    // A concurrent edit may have a newer snapshot than the connection response.
    const initial = await api.initial().catch(() => null);
    const account = id === 'loncapa' ? 'loncapaUser' : 'macId';
    updateSchool(initial?.settings ?? {
      ...state.settings,
      [account]: settings[account],
      enabled: { ...state.settings.enabled, [id]: settings.enabled[id] },
    });
  });
}

function connectSchoolInteractively(id, reconnect = false) {
  const dialog = $('settings-signin-dialog');
  if (dialog.open) return Promise.resolve(false);
  const title = $('settings-signin-title');
  const error = $('settings-signin-error');
  const actions = $('settings-signin-actions');
  const name = window.connectorCatalog.NAMES[id];
  title.textContent = `Sign in to ${name}`;
  error.hidden = true;
  dialog.classList.remove('shake');
  actions.replaceChildren();
  dialog.showModal();
  title.focus();
  return new Promise((resolve, reject) => {
    let panel;
    let finishing = false;
    let completed = false;
    function dispose(cancel) {
      const mounted = panel;
      panel = null;
      if (cancel) mounted?.cancel();
      mounted?.destroy();
    }
    function close() {
      if (!finishing) dialog.close();
    }
    dialog.oncancel = (event) => {
      event.preventDefault();
      close();
    };
    dialog.onclose = () => {
      dispose(!completed);
      resolve(false);
    };
    function leaveFor(task) {
      completed = true;
      dialog.close();
      dispose(true);
      return task();
    }
    async function confirmConnection() {
      if (finishing || !dialog.open) return;
      completed = true;
      finishing = true;
      retry.hidden = true;
      error.hidden = true;
      for (const button of actions.children) button.disabled = true;
      try {
        await loading.during($('settings-signin-panel'), () => finishInteractiveSignIn(id), {
          label: 'Checking connection', placeholder: window.signinPanel.placeholder,
        });
        resolve(true);
        dialog.close();
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
        retry.hidden = false;
        window.addMenu.shake(dialog);
      } finally {
        finishing = false;
        for (const button of actions.children) button.disabled = false;
        if (!retry.hidden) retry.focus();
      }
    }
    const retry = textButton('Try again', 'ink-button', confirmConnection);
    retry.hidden = true;
    const credentials = textButton('Save password to Keychain', 'text-button', () => {
      if (finishing) return;
      resolve(leaveFor(async () => {
        const settings = await connectSchoolWithCredentials(id);
        if (settings) updateSchool(settings);
        return Boolean(settings);
      }));
    });
    actions.append(retry);
    // While connecting Brightspace the school is not settled yet; the panel offers to remember the password.
    if (usesMcMasterSignIn(id) && (id !== 'avenue' || reconnect)) actions.append(credentials);
    if (reconnect) {
      if (usesMcMasterSignIn(id)) actions.append(textButton('Try saved password', 'text-button', () => {
        if (!finishing) report(leaveFor(() => api.signIn(id)));
      }));
      actions.append(textButton('Manage connection', 'text-button', () => {
        if (!finishing) leaveFor(() => manageSchool(id, name));
      }));
    }
    const cancel = textButton('Cancel', 'text-button', close);
    actions.append(cancel);
    try {
      panel = window.signinPanel.mount($('settings-signin-panel'), {
        site: id,
        school: id === 'avenue' && !reconnect ? state.settings.brightspaceHost : undefined,
        onDone: confirmConnection,
        onCancel: close,
      });
    } catch (failure) {
      reject(failure);
      dialog.close();
    }
  });
}

async function connectConnector(id, { reconnect = false } = {}) {
  if (!reconnect) return connectSchoolInteractively(id);
  // Onboarding has its own panel and calls this after the site's session is ready.
  await finishInteractiveSignIn(id);
  return true;
}

let connectorInvoker;

function focusConnector(id) {
  ($('connected-list').querySelector(`[data-connector="${id}"] button`)
    || document.querySelector('.settings-nav [aria-current="true"]')).focus();
}

function connectionRow(name, detail, action, task, { id, alert = false, syncing = false } = {}) {
  const row = el('div', 'row connection-row');
  const label = el('div', 'row-name', name);
  if (detail) {
    const status = el('small', alert ? 'note connector-alert' : 'note');
    status.append(el('span', 'connector-status-text', detail));
    if (syncing) status.dataset.syncing = 'true';
    label.append(status);
  }
  let busy = false;
  const button = textButton(action, action === 'Sign in' ? 'ink-button' : 'chip-button', async () => {
    if (busy) return;
    busy = true;
    if (id) connectorInvoker = id;
    else button.disabled = true;
    try { await loading.during(button, task, { label: `${action} ${name}` }); }
    catch (error) { toast(error.message, 'error'); }
    finally {
      busy = false;
      button.disabled = false;
    }
  });
  button.setAttribute('aria-label', action === 'Sign in' ? `Sign in to ${name}` : `${action} ${name}`);
  if (id) {
    row.dataset.connector = id;
    row.append(window.connectorCatalog.logo(id));
    button.setAttribute('aria-haspopup', 'dialog');
    button.classList.add('spring');
    if (action === 'Add') button.prepend(icon('plus'));
  }
  row.append(label, button);
  return row;
}

function showManage(name, options, disconnect) {
  const dialog = $('manage-dialog');
  const title = $('manage-title');
  title.textContent = name;
  $('manage-content').replaceChildren(
    ...options,
    connectionRow('Connection', '', 'Disconnect', async () => {
      if (!window.confirm(`Disconnect ${name}?`)) return;
      await disconnect();
      dialog.close();
    }),
  );
  dialog.showModal();
  title.focus();
}

function followedCourses(id) {
  const selected = (id === 'avenue' ? state.settings.avenueCourses : state.settings.followedCourseApps[id]) ?? null;
  return selected === null ? 'Following all courses' : `Following ${plural(selected.length, 'course')}`;
}

function manageSchool(id, name, after = () => {}, waiting = false) {
  const options = [connectionRow('Followed courses', followedCourses(id), 'Choose', () => {
    $('manage-dialog').close();
    if (id === 'avenue') showCourses();
    else showSchoolScopes(id, name, after);
  })];
  if (waiting) options.unshift(connectionRow('Approve on your phone', '', 'Show sign-in', () => api.showSignIn(id)));
  showManage(name, options, async () => {
    updateSchool(await api.disconnect(id));
    after();
  });
}

function connectorRow(id, name, after = () => {}, listed = false) {
  const active = state.settings.enabled[id];
  const site = state.sites.find((site) => site.id === id);
  const signedOut = active && site && needsAttention(site);
  const waiting = signedOut && site.auth.state === 'waiting-mfa';
  const paused = signedOut && site.auth.passwordPaused;
  const time = site?.health?.lastOkAt;
  const detail = !active ? 'Not connected' : paused ? passwordPauseMessage(site) : waiting ? 'Approve on your phone' : signedOut ? 'Needs sign-in'
    : site?.syncing ? 'Syncing…' : time ? `Synced ${ago(time)}` : 'Connected';
  return connectionRow(name, detail, paused ? 'Update password' : signedOut ? 'Sign in' : active ? 'Manage' : listed ? 'Add' : 'Connect', async () => {
    if (paused) { await updateSchoolPassword(id); return; }
    if (waiting) { manageSchool(id, name, after, true); return; }
    if (signedOut) { await connectSchoolInteractively(id, true); return; }
    if (!active) {
      if (!(await connectConnector(id))) return;
      after();
      if (id === 'avenue') showCourses();
      return;
    }
    manageSchool(id, name, after);
  }, { id: listed ? id : undefined, alert: signedOut, syncing: active && !signedOut && site?.syncing });
}

const cloudDestination = ({ selection: [calendar], byCourse }) => !calendar ? 'Choose a calendar'
  : `Writing events to ${byCourse ? 'course calendars and ' : ''}${calendar.name}`;

function courseCalendarsRow(item, destination) {
  const label = 'A calendar for each course';
  const row = el('label', 'row');
  const control = el('span', 'switch');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = item.byCourse;
  input.setAttribute('aria-label', label);
  input.addEventListener('change', async () => {
    input.disabled = true;
    try {
      const saved = await loading.during(row, () => api.cloudByCourse(item.id, input.checked), { label: 'Saving preference' });
      destination.querySelector('.connector-status-text').textContent = cloudDestination(saved);
      showSaved();
    } catch (error) {
      input.checked = !input.checked;
      toast(error.message, 'error');
    } finally { input.disabled = false; }
  });
  control.append(input, el('span'));
  row.append(el('span', 'row-name', label), control);
  return row;
}

function cloudRow(item, after = () => {}, listed = false) {
  const connected = cloudConnected(item);
  const isTeams = item.id === 'teams';
  const needsAccess = item.status === 'needs-you';
  const detail = item.requiresSignIn ? 'Needs sign-in' : needsAccess ? 'Check account access' : isTeams
    ? `Following ${plural(item.selection.length, 'team')}` : cloudDestination(item);
  const name = listed ? window.connectorCatalog.NAMES[item.id] : item.name;
  const action = item.requiresSignIn ? 'Sign in' : connected ? 'Manage' : listed ? 'Add' : 'Connect';
  const row = connectionRow(name, connected ? detail : 'Not connected', action, () => {
    if (!connected) { showCloud(item, after); return; }
    const destination = connectionRow(needsAccess ? 'Account access' : isTeams ? 'Followed teams' : 'Destination', detail, needsAccess ? 'Reconnect' : 'Choose', () => {
      $('manage-dialog').close();
      showCloud(item, after);
    });
    const byCourse = !isTeams && !needsAccess && item.selection.length;
    showManage(item.name, [destination, ...(byCourse ? [courseCalendarsRow(item, destination)] : [])], async () => {
      await api.cloudDisconnect(item.id);
      showSaved();
      after();
    });
  }, { id: listed ? item.id : undefined, alert: item.requiresSignIn });
  if (listed) row.dataset.item = JSON.stringify(item);
  return row;
}

function appleRow(after = () => {}, listed = false) {
  const name = 'Apple Calendar';
  const { appleCalendar, appleCalendarDestination } = state.settings;
  const detail = appleCalendarDestination || 'OnTheSamePage';
  return connectionRow(name, appleCalendar ? `Writing events to ${detail}` : 'Not connected', appleCalendar ? 'Manage' : listed ? 'Add' : 'Connect', async () => {
    if (!appleCalendar) {
      if ((await api.calendarAccess(true)) !== 'granted') throw new Error('Allow Calendar access in System Settings to connect.');
      showAppleCalendar(after);
      return;
    }
    showManage(name, [
      connectionRow('Destination', detail, 'Choose', () => {
        $('manage-dialog').close();
        showAppleCalendar(after);
      }),
    ], async () => {
      await applySettings({ appleCalendar: false });
      after();
    });
  }, { id: listed ? 'apple' : undefined });
}

function availableCloud() {
  return state.cloudConnectors.filter((item) => item.status !== 'unavailable' && (item.id !== 'icloud' || !hasMacCalendar() || cloudConnected(item)));
}

function connectorSkeleton() {
  const row = el('div', 'row connection-row');
  row.setAttribute('aria-hidden', 'true');
  const label = el('span', 'row-name');
  label.append(el('span', 'skeleton connector-skeleton-name'), el('span', 'skeleton connector-skeleton-status'));
  row.append(el('span', 'skeleton connector-skeleton-logo'), label, el('span', 'skeleton connector-skeleton-button'));
  return row;
}

function connectorGroup(title, rows) {
  const section = el('section', 'group settings-connector-group');
  const list = el('div', 'rows');
  list.append(...rows);
  section.append(el('h2', '', title), list);
  return section;
}

function connectorPlaceholders() {
  const groups = el('div', 'connector-groups');
  for (const { title, ids } of window.connectorCatalog.GROUPS) {
    const rows = ids.filter((id) => id !== 'echo' && (id !== 'apple' || document.body.classList.contains('is-mac'))
      && (id !== 'icloud' || !document.body.classList.contains('is-mac'))).map(connectorSkeleton);
    if (rows.length) groups.append(connectorGroup(title, rows));
  }
  return groups;
}

function settingsPlaceholders(section) {
  const list = el('div', 'rows settings-placeholder-rows');
  for (const current of section.querySelectorAll('.row')) {
    const row = el('div', current.className);
    const name = el('span', 'row-name');
    name.append(el('span', 'skeleton connector-skeleton-name'));
    row.append(name);
    if (current.classList.contains('settings-reminder')) row.append(el('span', 'skeleton settings-reminder-skeleton'));
    const control = current.querySelector('.switch') ? 'settings-switch-skeleton' : 'connector-skeleton-button';
    row.append(el('span', `skeleton ${control}`));
    list.append(row);
  }
  return list;
}

function showPendingSync(row) {
  const status = row.querySelector('[data-syncing]');
  if (status) loading.begin(status, { placeholder: () => el('span', 'skeleton connector-sync-skeleton') });
}

function renderConnectors() {
  const host = $('connected-list');
  if (!state.settings) return;
  if (!host.dataset.signature && (state.page !== 'settings' || state.section !== 'connectors')) return;
  const { GROUPS, NAMES } = window.connectorCatalog;
  const cloud = new Map(availableCloud().map((item) => [item.id, item]));
  const focus = document.activeElement?.closest('#connected-list [data-connector]')?.dataset.connector;
  const sections = [];
  const signature = [state.platform, ...cloud.values()];
  for (const { title, ids } of GROUPS) {
    const rows = [];
    for (const id of ids) {
      // Echo360 follows Brightspace and has no independent connection to manage.
      if (id === 'echo') continue;
      if (SCHOOL_CONNECTORS.some(([key]) => key === id)) {
        rows.push(connectorRow(id, NAMES[id], undefined, true));
      } else if (id === 'apple' && hasMacCalendar()) {
        rows.push(appleRow(undefined, true));
      } else if (cloud.has(id)) {
        rows.push(cloudRow(cloud.get(id), undefined, true));
      }
    }
    if (!rows.length) continue;
    sections.push(connectorGroup(title, rows));
    signature.push(rows.map((row) => row.textContent));
  }
  const next = JSON.stringify(signature);
  if (host.dataset.signature === next) return;
  const currentRows = [...host.querySelectorAll('[data-connector]')];
  const nextRows = sections.flatMap((section) => [...section.querySelectorAll('[data-connector]')]);
  const sameRows = currentRows.length > 0 && currentRows.map((row) => row.dataset.connector).join() === nextRows.map((row) => row.dataset.connector).join();
  host.dataset.signature = next;
  if (sameRows) {
    // Keep the connector controls in place when only the sync status changes.
    nextRows.forEach((row, index) => {
      const current = currentRows[index];
      const oldStatus = current.querySelector('.note');
      const status = row.querySelector('.note');
      const oldText = oldStatus?.querySelector('.connector-status-text').textContent;
      const text = status?.querySelector('.connector-status-text').textContent;
      const oldAction = current.querySelector('button').textContent;
      const action = row.querySelector('button').textContent;
      const sameAction = oldAction === action && current.dataset.item === row.dataset.item;
      if (sameAction && oldText === text) return;
      if (oldStatus) loading.cancel(oldStatus);
      if (sameAction && action === 'Manage' && oldStatus && status) {
        oldStatus.replaceWith(status);
        showPendingSync(current);
      } else {
        current.replaceWith(row);
        showPendingSync(row);
      }
      if (status && !status.dataset.syncing && oldText !== text) loading.enter([status.querySelector('.connector-status-text')]);
    });
  } else {
    for (const status of host.querySelectorAll('[data-syncing]')) loading.cancel(status);
    host.replaceChildren(...sections);
    nextRows.forEach(showPendingSync);
    loading.enter(nextRows);
  }
  if (focus && !host.contains(document.activeElement)) {
    focusConnector(focus);
  }
}

function showSchoolScopes(id, name, after = () => {}) {
  const saved = state.settings.followedCourseApps[id];
  showCloud({ id, name, selection: saved?.map((id) => ({ id })) || [], schoolScoped: true, defaultAll: saved === null, status: 'connected' }, after);
}

function showAppleCalendar(after = () => {}) {
  const destination = state.settings.appleCalendarDestination;
  const selection = destination ? [{ id: destination === 'OnTheSamePage' ? 'new-calendar' : destination }] : [];
  showCloud({ id: 'apple-native', name: 'Apple Calendar', selection, status: 'connected' }, after);
}

let cloudView = 0;

function showCloud(item, after = () => {}) {
  const view = ++cloudView;
  const dialog = $('cloud-dialog');
  const title = $('cloud-title');
  const content = $('cloud-content');
  const actions = $('cloud-actions');
  const message = $('cloud-message');
  let busy = false;
  let signingIn = false;
  title.textContent = item.name;
  function button(text, callback, primary = false) {
    const control = textButton(text, primary ? 'ink-button' : 'text-button', async () => {
      if (busy) return;
      busy = true;
      const buttons = [...actions.querySelectorAll('button')];
      buttons.filter((node) => node.textContent !== 'Close').forEach((node) => { node.disabled = true; });
      try { await loading.during(control, callback, { label: text }); }
      catch (error) { if (view === cloudView && dialog.open) message.textContent = error.message; }
      finally { busy = false; buttons.forEach((node) => { node.disabled = false; }); }
    });
    actions.append(control);
  }
  function reset() {
    content.replaceChildren();
    actions.replaceChildren();
    actions.append(textButton('Close', 'text-button', () => {
      if (busy && !signingIn) return;
      if (signingIn) report(api.cloudCancel(item.id));
      dialog.close();
    }));
    message.textContent = '';
  }
  function choose(choices) {
    reset();
    const multiple = item.id === 'teams' || item.schoolScoped;
    title.textContent = item.schoolScoped ? 'Choose your courses' : item.id === 'teams' ? 'Choose your teams' : 'Choose a calendar';
    const selected = new Set((item.defaultAll ? choices : item.selection).map(({ id }) => id));
    const items = multiple ? choices
      : [{ id: 'new-calendar', name: 'OnTheSamePage calendar' }, ...choices];
    if (!multiple && items.length && !items.some(({ id }) => selected.has(id))) selected.add(items[0].id);
    const fields = items.map(({ id, name }) => {
      const input = el('input');
      input.type = multiple ? 'checkbox' : 'radio';
      input.name = 'cloud-destination';
      input.value = id;
      input.checked = selected.has(id);
      const row = el('label', 'row setup-option');
      row.append(input, el('span', 'row-name', name));
      content.append(row);
      return input;
    });
    loading.enter([...content.children]);
    if (!fields.length) message.textContent = item.schoolScoped ? 'There are no separate course pages to choose.' : item.id === 'teams' ? 'No teams found.' : 'No calendars found.';
    else button(item.schoolScoped ? 'Save courses' : item.id === 'teams' ? 'Save teams' : 'Publish here', async () => {
      const destinations = fields.filter(({ checked }) => checked).map(({ value }) => value);
      if (item.id === 'apple-native') {
        state.settings = await api.calendarDestination(destinations[0]);
        renderSettings();
        renderConnectors();
      } else if (item.schoolScoped) {
        state.settings = await api.courseAppFollow(item.id, destinations);
        renderSettings();
        renderConnectors();
      } else await api.cloudSelect(item.id, destinations);
      showSaved();
      dialog.close();
      after();
    }, true);
  }
  function signIn() {
    reset();
    if (item.id === 'icloud') {
      const email = el('input');
      email.type = 'email';
      email.autocomplete = 'username';
      email.setAttribute('aria-label', 'Apple Account email');
      const password = el('input');
      password.type = 'password';
      password.autocomplete = 'off';
      password.setAttribute('aria-label', 'App-specific password');
      const emailLabel = el('label', 'row-name', 'Apple Account email');
      emailLabel.append(email);
      const keyLabel = el('label', 'row-name', 'App-specific password');
      keyLabel.append(password);
      content.append(emailLabel, keyLabel);
      message.textContent = 'Create an app-specific password in your Apple Account.';
      button('Connect', async () => {
        try {
          const choices = await api.cloudConnect(item.id, { username: email.value, password: password.value });
          if (view === cloudView && dialog.open) choose(choices);
        } finally { password.value = ''; }
      }, true);
    } else {
      const autoCalendar = ['google', 'outlook'].includes(item.id);
      if (autoCalendar) message.textContent = 'Deadlines will publish to your OnTheSamePage calendar. You can change it in Settings.';
      button(autoCalendar ? 'Sign in and sync' : 'Sign in', async () => {
        signingIn = true;
        message.textContent = 'Finish signing in in your browser.';
        try {
          if (autoCalendar) {
            const result = await loading.during(content, () => api.cloudConnectCalendar(item.id), { placeholder: choicePlaceholder });
            if (view !== cloudView || !dialog.open) return;
            if (result.publishing) {
              dialog.close();
              showSaved();
              toast('Calendar connected. Syncing deadlines…');
              after();
            } else {
              choose(result.choices);
              message.textContent = result.detail;
            }
          } else {
            const choices = await loading.during(content, () => api.cloudConnect(item.id), { placeholder: choicePlaceholder });
            if (view === cloudView && dialog.open) choose(choices);
          }
        } finally { signingIn = false; }
      }, true);
    }
  }
  loading.cancel(content);
  reset();
  dialog.oncancel = (event) => {
    if (signingIn) report(api.cloudCancel(item.id));
    else if (busy) event.preventDefault();
  };
  if (!dialog.open) dialog.showModal();
  dialog.onclose = () => { if (!dialog.open) loading.cancel(content); };
  title.focus();
  if (item.status === 'connected') {
    loading.during(content, () => item.schoolScoped ? api.courseAppChoices(item.id)
      : item.id === 'apple-native' ? api.calendarChoices() : api.cloudChoices(item.id), { placeholder: choicePlaceholder }).then((choices) => { if (view === cloudView && dialog.open) choose(choices); }).catch((error) => {
      if (view === cloudView && dialog.open) { if (item.id !== 'apple-native' && !item.schoolScoped) signIn(); message.textContent = error.message; }
    });
  } else signIn();
}
