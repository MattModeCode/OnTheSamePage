'use strict';

const os = require('node:os');
const nodePath = require('node:path');
const { isBrightspaceHost } = require('./brightspace.cjs');
const { AVENUE_HOST } = require('./sites.cjs');
const MAX_NOTIFY_MINUTES = 7 * 24 * 60;
const TOUR_STATES = ['unseen', 'done', 'skipped'];
const THEMES = Object.freeze(['system', 'light', 'dark']);
const SITES = Object.freeze(['avenue', 'echo', 'childsmath', 'loncapa']);
// Minutes between background syncs, per site.
const INTERVAL_LIMITS = Object.freeze({ min: 15, max: 24 * 60 });
const DEADLINES_INTERVAL_LIMITS = Object.freeze({ min: 5, max: 240 });

const DEADLINE_MODES = Object.freeze(['on', 'standby', 'off']);
// How many months ahead the board and calendar show; 0 shows everything.
const LOOK_AHEAD_MONTHS = Object.freeze([0, 1, 2, 3, 6]);
const MAX_COURSE_ROOT = 200;
// Bump when a migration is added to migrateSettings. A file without it predates the migrations.
const SETTINGS_SCHEMA = 5;

const platformPath = (platform) => (platform === 'win32' ? nodePath.win32 : nodePath.posix);

function defaultsFor(platform = process.platform) {
  return Object.freeze({
    schema: SETTINGS_SCHEMA,
    macId: '',
    // The school's Brightspace. Empty until one is chosen.
    brightspaceHost: '',
    rememberPassword: true,
    // Off until the person says yes on the first-run prompt, so the OS permission prompt is never a surprise.
    notifications: Object.freeze({
      enabled: false,
      firstAsked: false,
      offsets: Object.freeze([
        Object.freeze({ enabled: true, minutes: 24 * 60 }),
        Object.freeze({ enabled: true, minutes: 120 }),
      ]),
    }),
    launchAtLogin: true,
    theme: 'system',
    lookAheadMonths: 0,
    intervals: Object.freeze({ avenue: 120, echo: 60, childsmath: 60, loncapa: 60, avenueDeadlines: 15 }),
    // Echo360 is dormant. Preserve the legacy preference if this feature returns.
    enabled: Object.freeze({ avenue: true, echo: false, childsmath: true, loncapa: true }),
    loncapaUser: '',
    loncapaDomain: 'macphys',
    apiPort: 8770,
    courseRoot: platform === 'win32' ? '~\\Documents\\McMaster\\First Year' : '~/Documents/McMaster/First Year',
    keepAwake: false,
    // Child's Math, LON-CAPA and the Brightspace deadline pass. Standby only matters while syncing with other devices.
    deadlineMode: 'on',
    link: Object.freeze({ enabled: false, repo: '', name: os.hostname().slice(0, 60) || 'This computer' }),
  });
}

const DEFAULTS = defaultsFor();

// "~", "~/x" and "~\x" mean the home folder; anything else is returned as given.
function expandHome(value, { home = os.homedir(), platform = process.platform } = {}) {
  const match = /^~(?:[\\/]+(.*))?$/.exec(value);
  if (!match) return value;
  return match[1] ? platformPath(platform).join(home, match[1]) : home;
}

function validateCourseRoot(input, platform, home) {
  if (input !== undefined && typeof input !== 'string') throw new Error('Enter the course folder as text.');
  const value = (input ?? defaultsFor(platform).courseRoot).trim();
  if (!value) throw new Error('Enter the course folder.');
  if (value.includes('\0')) throw new Error('The course folder cannot contain a null character.');
  const expanded = expandHome(value, { platform, home });
  const paths = platformPath(platform);
  if (!paths.isAbsolute(expanded)) throw new Error('The course folder must be a full path, or start with ~.');
  if (/^[\\/]{2}/.test(expanded)) throw new Error('The course folder must be on this computer, not a network share.');
  if (expanded.split(/[\\/]/).includes('..')) throw new Error('The course folder cannot contain "..".');
  const resolved = paths.resolve(expanded);
  if (resolved === paths.parse(resolved).root || resolved === paths.resolve(home)) {
    throw new Error('Choose a folder inside your home folder or on a drive, not the top of either.');
  }
  if (expanded.length > MAX_COURSE_ROOT) throw new Error(`The course folder path can be at most ${MAX_COURSE_ROOT} characters.`);
  return value;
}

// One-time changes to a settings file saved by an older version. Runs on load, before validation;
// the schema number then makes sure it never runs again, so a later choice by the person is kept.
function migrateSettings(raw, { platform = process.platform } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.schema >= SETTINGS_SCHEMA) return raw;
  let migrated = { ...raw };
  const from = Number.isInteger(raw.schema) ? raw.schema : 0;
  if (from < 2) {
    // Echo360 files already on disk stay; the Mac just stops fetching them.
    if (platform === 'darwin') migrated.enabled = { ...raw.enabled, echo: false };
  }
  if (from < 3) migrated.deadlineMode = raw.deadlineMode === 'off' ? 'off' : 'on';
  // Before version 5 the only Brightspace was McMaster's. Someone who never got into it picks their own school.
  if (from < 5) migrated.brightspaceHost = raw.enabled?.avenue === false && !raw.macId ? '' : AVENUE_HOST;
  return { ...migrated, schema: SETTINGS_SCHEMA };
}

const LINK_REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const MAX_LINK_NAME = 60;

function validateLink(input) {
  const link = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const repo = String(link.repo ?? DEFAULTS.link.repo).trim();
  if ((repo || link.enabled === true) && !LINK_REPO.test(repo)) throw new Error('Enter the sync repo as owner/name.');
  const name = String(link.name ?? DEFAULTS.link.name).replace(/\s+/g, ' ').trim() || DEFAULTS.link.name;
  if (name.length > MAX_LINK_NAME) throw new Error(`The computer name can be at most ${MAX_LINK_NAME} characters.`);
  return { enabled: link.enabled === true, repo, name };
}

function integer(value, label, min, max) {
  const number = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  if (value === null || !Number.isInteger(number) || number < min || number > max) throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
  return number;
}

const plainObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function validateNotifications(input, defaults) {
  const notifications = plainObject(input);
  const offsets = defaults.offsets.map((offset, index) => {
    const given = plainObject(Array.isArray(notifications.offsets) ? notifications.offsets[index] : undefined);
    return {
      enabled: typeof given.enabled === 'boolean' ? given.enabled : offset.enabled,
      minutes: integer(given.minutes ?? offset.minutes, 'Reminder time', 1, MAX_NOTIFY_MINUTES),
    };
  });
  return {
    enabled: notifications.enabled === true,
    firstAsked: notifications.firstAsked === true,
    offsets,
  };
}

function validateSettings(input = {}, { platform = process.platform, home = os.homedir() } = {}) {
  const defaults = defaultsFor(platform);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid settings.');
  const theme = input.theme ?? defaults.theme;
  if (!THEMES.includes(theme)) throw new Error('Theme must be system, light or dark.');
  const lookAheadMonths = Number(input.lookAheadMonths ?? defaults.lookAheadMonths);
  if (!LOOK_AHEAD_MONTHS.includes(lookAheadMonths)) throw new Error('Choose how far ahead to show from the list.');
  const macId = String(input.macId ?? '').trim().toLowerCase().replace(/@mcmaster\.ca$/, '');
  if (macId && !/^[a-z0-9._-]{1,40}$/.test(macId)) throw new Error('Enter your MacID, the part before @mcmaster.ca.');
  const brightspaceHost = String(input.brightspaceHost ?? defaults.brightspaceHost).trim().toLowerCase();
  if (brightspaceHost && !isBrightspaceHost(brightspaceHost)) throw new Error('Enter your school’s Brightspace address.');
  const loncapaUser = String(input.loncapaUser ?? '').trim();
  if (loncapaUser && !/^[A-Za-z0-9._@-]{1,64}$/.test(loncapaUser)) throw new Error('Enter your LON-CAPA username.');
  const loncapaDomain = String(input.loncapaDomain ?? defaults.loncapaDomain).trim().toLowerCase() || defaults.loncapaDomain;
  if (!/^[a-z0-9_-]{1,40}$/.test(loncapaDomain)) throw new Error('Enter the LON-CAPA domain, such as macphys.');
  const intervals = {};
  const enabled = {};
  for (const site of SITES) {
    intervals[site] = integer(input.intervals?.[site] ?? defaults.intervals[site], 'Sync interval', INTERVAL_LIMITS.min, INTERVAL_LIMITS.max);
    enabled[site] = typeof input.enabled?.[site] === 'boolean' ? input.enabled[site] : defaults.enabled[site];
  }
  intervals.avenueDeadlines = integer(input.intervals?.avenueDeadlines ?? defaults.intervals.avenueDeadlines, 'Deadline check interval', DEADLINES_INTERVAL_LIMITS.min, DEADLINES_INTERVAL_LIMITS.max);
  const deadlineMode = input.deadlineMode ?? defaults.deadlineMode;
  if (!DEADLINE_MODES.includes(deadlineMode)) throw new Error('Deadline checks must be on, standby or off.');
  return {
    schema: SETTINGS_SCHEMA,
    setupStep: [0, 1, 2, 3, 4, 5, 6].includes(input.setupStep) ? input.setupStep : 6,
    avenueCourses: Array.isArray(input.avenueCourses) ? [...new Set(input.avenueCourses.filter((id) => /^\d{1,16}$/.test(String(id))).map(String))].slice(0, 500) : null,
    followedCourseApps: Object.fromEntries(['childsmath', 'loncapa'].map((id) => {
      const selected = input.followedCourseApps?.[id];
      return [id, Array.isArray(selected) ? [...new Set(selected.filter((value) => typeof value === 'string' && value.length <= 2048))].slice(0, 100) : null];
    })),
    appleCalendarDestination: typeof input.appleCalendarDestination === 'string' && /^(?:OnTheSamePage|id:[^\p{C}]{1,256})$/u.test(input.appleCalendarDestination) ? input.appleCalendarDestination : null,
    appleCalendar: typeof input.appleCalendar === 'boolean' ? input.appleCalendar : platform === 'darwin',
    macId, brightspaceHost,
    loncapaUser, loncapaDomain,
    rememberPassword: input.rememberPassword !== false,
    notifications: validateNotifications(input.notifications, defaults.notifications),
    launchAtLogin: input.launchAtLogin !== false,
    // 'unseen' until the tour is offered; an existing install that never had the field is treated as done.
    tourState: TOUR_STATES.includes(input.tourState) ? input.tourState : 'done',
    theme, lookAheadMonths,
    intervals, enabled,
    link: validateLink(input.link),
    apiPort: integer(input.apiPort ?? defaults.apiPort, 'Board API port', 1024, 65535),
    courseRoot: validateCourseRoot(input.courseRoot, platform, home),
    keepAwake: input.keepAwake === true,
    deadlineMode,
  };
}

module.exports = { THEMES, SITES, DEADLINE_MODES, SETTINGS_SCHEMA, DEFAULTS, defaultsFor, expandHome, migrateSettings, validateSettings };
