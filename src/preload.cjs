'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const invoke = async (channel, value) => {
  const result = await ipcRenderer.invoke(channel, value);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
const subscribe = (channel, callback) => {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};
contextBridge.exposeInMainWorld('ots', Object.freeze({
  connect: (id, credentials, { interactive = false } = {}) => invoke('connector:connect', { id, credentials, interactive }),
  disconnect: (site) => invoke('connector:disconnect', site),
  courseAppChoices: (id) => invoke('connector:scopes', id),
  courseAppFollow: (id, selected) => invoke('connector:follow', { id, selected }),
  brightspaceSchool: (address) => invoke('connector:school', address),
  avenueCourses: () => invoke('connector:courses'),
  cloudConnect: (id, credentials) => invoke('cloud:connect', { id, credentials }),
  cloudConnectCalendar: (id) => invoke('cloud:connect-calendar', id),
  cloudCancel: (id) => invoke('cloud:cancel', id),
  cloudChoices: (id) => invoke('cloud:choices', id),
  cloudSelect: (id, selected) => invoke('cloud:select', { id, selected }),
  cloudByCourse: (id, on) => invoke('cloud:by-course', { id, on }),
  cloudDisconnect: (id) => invoke('cloud:disconnect', id),
  cloudSync: () => invoke('cloud:sync'),
  onCloud: (callback) => subscribe('app:cloud', callback),
  initial: () => invoke('app:initial'),
  save: (input) => invoke('app:save', input),
  savePassword: (account, password) => invoke('app:password', { account, password }),
  forgetPassword: (account) => invoke('app:forget', account),
  syncNow: (site) => invoke('app:sync', site),
  status: () => invoke('app:status'),
  // target: a linked computer's id, to run the sign-in there instead.
  signIn: (site, target = null) => invoke('app:signin', { site: String(site), target: typeof target === 'string' ? target : null }),
  signInOpen: (site) => invoke('app:signin-open', { site }),
  signInAnswer: (answer) => invoke('app:signin-answer', answer),
  signInCancel: (site, attempt) => invoke('app:signin-cancel', { site, attempt }),
  onSignInStep: (callback) => subscribe('app:signin-step', callback),
  showSignIn: (site) => invoke('app:show-signin', site),
  addCard: (input) => invoke('board:add', input),
  editCard: (id, changes, previous) => invoke('board:edit', { id, changes, previous }),
  previewTickets: (text) => invoke('board:preview', text),
  hideDescribe: () => invoke('app:hide-describe'),
  addCards: (tickets) => invoke('board:add-many', tickets),
  doneCard: (id) => invoke('board:done', id),
  reopenCard: (id) => invoke('board:reopen', id),
  readNotice: (id) => invoke('notices:read', id),
  dismissNotice: (id) => invoke('notices:dismiss', id),
  dismissAllNotices: () => invoke('notices:dismiss-all'),
  openNotice: (id) => invoke('notices:open', id),
  testNotification: () => invoke('notify:test'),
  openNotificationSettings: () => invoke('notify:open-settings'),
  calendarChoices: () => invoke('calendar:choices'),
  calendarDestination: (id) => invoke('calendar:destination', id),
  calendarStatus: () => invoke('calendar:status'),
  calendarAccess: (choose = false) => invoke('calendar:access', { choose: choose === true }),
  saveLinkToken: (token) => invoke('app:link-token', { token: typeof token === 'string' ? token : '' }),
  removeLinkToken: () => invoke('app:link-token-clear'),
  copySetupCode: () => invoke('app:link-code'),
  joinLink: (code) => invoke('app:link-join', { code: typeof code === 'string' ? code : '' }),
  openLinkTokenPage: () => invoke('app:link-token-page'),
  checkLink: (repo) => invoke('app:link-check', { repo: typeof repo === 'string' ? repo : '' }),
  onLog: (callback) => subscribe('app:log', callback),
  onSync: (callback) => subscribe('app:sync', callback),
  onNotices: (callback) => subscribe('app:notices', callback),
  onBoard: (callback) => subscribe('app:board', callback),
  onStatus: (callback) => subscribe('app:status', callback),
  onLink: (callback) => subscribe('app:link', callback),
  onFocusCard: (callback) => subscribe('app:focus-card', callback),
}));
