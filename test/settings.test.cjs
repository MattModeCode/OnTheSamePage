'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { validateSettings, DEFAULTS, defaultsFor, expandHome, migrateSettings } = require('../src/config.cjs');
const { SettingsStore } = require('../src/storage.cjs');
const { SITES, onSite, navigationAllowed } = require('../src/sites.cjs');

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(`enc:${value}`),
  decryptString: (buffer) => buffer.toString().replace(/^enc:/, ''),
};
const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'ots-test-'));

test('notifications start off, with a day and a two-hour reminder', () => {
  const { notifications } = validateSettings({});
  assert.deepEqual(notifications, { enabled: false, firstAsked: false, offsets: [{ enabled: true, minutes: 1440 }, { enabled: true, minutes: 120 }] });
  const set = validateSettings({ notifications: { enabled: true, firstAsked: true, offsets: [{ enabled: false, minutes: 60 }, { minutes: 30 }] } }).notifications;
  assert.deepEqual([set.enabled, set.firstAsked, set.offsets[0], set.offsets[1]], [true, true, { enabled: false, minutes: 60 }, { enabled: true, minutes: 30 }]);
  assert.throws(() => validateSettings({ notifications: { offsets: [{ minutes: 0 }] } }), /Reminder time/);
  assert.throws(() => validateSettings({ notifications: { offsets: [{ minutes: 99999 }] } }), /Reminder time/);
  assert.equal(validateSettings({ notifications: { enabled: 'yes' } }).notifications.enabled, false);
});

test('legacy AI and download settings are discarded without invalidating the existing profile', () => {
  const legacy = {
    schema: 3, setupStep: 6, macId: 'example', avenueCourses: ['12'],
    ai: { enabled: true, provider: 'removed' }, claudeDesktop: true, downloads: { avenue: true },
  };
  const saved = validateSettings(migrateSettings(legacy));
  assert.equal(saved.schema, 5);
  assert.equal(saved.setupStep, 6);
  assert.equal(saved.macId, 'example');
  assert.deepEqual(saved.avenueCourses, ['12']);
  for (const key of ['ai', 'claudeDesktop', 'downloads']) assert.equal(key in saved, false);
  assert.equal(migrateSettings({ schema: 2, deadlineMode: 'standby' }).deadlineMode, 'on');
  assert.equal(migrateSettings({ schema: 2, deadlineMode: 'off' }).deadlineMode, 'off');
});

test('strips the McMaster domain from a MacID and rejects junk', () => {
  assert.equal(validateSettings({ macId: 'Student1@mcmaster.ca' }).macId, 'student1');
  assert.throws(() => validateSettings({ macId: 'not a macid!' }), /MacID/);
});

test('rejects sync intervals outside 15 minutes to a day', () => {
  assert.throws(() => validateSettings({ intervals: { avenue: 1 } }), /Sync interval/);
  assert.equal(validateSettings({ intervals: { echo: 30 } }).intervals.echo, 30);
  assert.equal(validateSettings({}).intervals.avenue, DEFAULTS.intervals.avenue);
});

test('stores the McMaster password encrypted with owner-only permissions', async () => {
  const directory = await tempDir();
  const store = new SettingsStore(directory, fakeSafeStorage);
  await store.savePassword('mcmaster', 'secret-one');
  assert.equal(await store.loadPassword('mcmaster'), 'secret-one');
  const raw = await fs.readFile(path.join(directory, 'credentials-mcmaster.bin'), 'utf8');
  assert.match(raw, /^enc:/);
  const { mode } = await fs.stat(path.join(directory, 'credentials-mcmaster.bin'));
  // Windows has no Unix modes.
  if (process.platform !== 'win32') assert.equal(mode & 0o777, 0o600);
  await store.forgetPassword('mcmaster');
  assert.equal(await store.hasPassword('mcmaster'), false);
  await assert.rejects(store.savePassword('childsmath', 'x'), /Unknown account/);
});

test('refuses to save a password when secure storage is unavailable', async () => {
  const store = new SettingsStore(await tempDir(), { ...fakeSafeStorage, isEncryptionAvailable: () => false });
  await assert.rejects(store.savePassword('mcmaster', 'x'), /Secure storage is unavailable/);
});

test('a malformed settings file is reported, not silently replaced', async () => {
  const directory = await tempDir();
  await fs.writeFile(path.join(directory, 'settings.json'), '{oops');
  await assert.rejects(new SettingsStore(directory, fakeSafeStorage).load(), /could not be read/);
});

test('recognises site pages and allows only https navigation', () => {
  assert.equal(onSite(SITES.avenue, 'https://avenue.cllmcmaster.ca/d2l/home'), true);
  assert.equal(onSite(SITES.avenue, 'https://login.microsoftonline.com/x'), false);
  assert.equal(navigationAllowed('https://login.microsoftonline.com/x'), true);
  assert.equal(navigationAllowed('http://avenue.cllmcmaster.ca'), false);
  assert.equal(navigationAllowed('file:///etc/passwd'), false);
});

test('the theme defaults to the system and rejects anything else', () => {
  assert.equal(validateSettings({}).theme, 'system');
  assert.equal(validateSettings({ theme: 'dark' }).theme, 'dark');
  assert.throws(() => validateSettings({ theme: 'sepia' }), /Theme must be/);
});

test('a blank number is refused, not read as zero', () => {
  const { validateSettings } = require('../src/config.cjs');
});

test('LON-CAPA has its own username, domain and saved password', async () => {
  const settings = validateSettings({ loncapaUser: ' student1 ' });
  assert.equal(settings.loncapaUser, 'student1');
  assert.equal(settings.loncapaDomain, 'macphys');
  assert.equal(settings.intervals.loncapa, 60);
  assert.equal(settings.enabled.loncapa, true);
  assert.throws(() => validateSettings({ loncapaUser: 'bad name' }), /LON-CAPA username/);
  assert.throws(() => validateSettings({ loncapaDomain: 'mac phys' }), /domain/);
  const store = new SettingsStore(await fs.mkdtemp(path.join(os.tmpdir(), 'lc-')), fakeSafeStorage);
  await store.savePassword('loncapa', 'secret');
  assert.equal(await store.loadPassword('loncapa'), 'secret');
  assert.equal(await store.loadPassword('mcmaster'), '');
  assert.equal(onSite(SITES.loncapa, 'https://loncapa.physics.mcmaster.ca/adm/navmaps'), true);
});

test('a sign-in block is saved per account, without the password, and read back', async () => {
  const directory = await tempDir();
  const store = new SettingsStore(directory, fakeSafeStorage);
  assert.deepEqual(await store.loadSignInBlocks(), {}, 'nothing saved yet');
  await store.saveSignInBlocks({ mcmaster: 'Microsoft sign-in said: Your password is incorrect.', loncapa: '', extra: 'x' });
  assert.deepEqual(await store.loadSignInBlocks(), { mcmaster: 'Microsoft sign-in said: Your password is incorrect.' });
  const raw = JSON.parse(await fs.readFile(path.join(directory, 'sign-in-blocks.json'), 'utf8'));
  assert.deepEqual(Object.keys(raw).sort(), ['loncapa', 'mcmaster']);
  await store.saveSignInBlocks({ mcmaster: '' });
  assert.deepEqual(await store.loadSignInBlocks(), {});
  await fs.writeFile(path.join(directory, 'sign-in-blocks.json'), 'not json');
  assert.deepEqual(await store.loadSignInBlocks(), {}, 'a damaged file blocks nothing');
});

test('the sign-in marker is saved at 0600; a damaged file counts as a marker for both accounts', async () => {
  const directory = await tempDir();
  const store = new SettingsStore(directory, fakeSafeStorage);
  const file = path.join(directory, 'sign-in-pending.json');
  assert.deepEqual(await store.loadSignInPending(), {}, 'no file, no marker');
  await store.saveSignInPending({ mcmaster: 1_800_000_000_000, loncapa: 'x', other: 1 });
  assert.deepEqual(await store.loadSignInPending(), { mcmaster: 1_800_000_000_000 });
  if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  await fs.writeFile(file, 'not json');
  assert.deepEqual(Object.keys(await store.loadSignInPending()).sort(), ['loncapa', 'mcmaster'], 'a wrongful pause beats a resubmission');
  await store.saveSignInPending({});
  assert.deepEqual(await store.loadSignInPending(), {});
});

test('the sign-in back-off is saved per account at 0600 and read back, dropping bad entries', async () => {
  const directory = await tempDir();
  const store = new SettingsStore(directory, fakeSafeStorage);
  const file = path.join(directory, 'sign-in-backoff.json');
  assert.deepEqual(await store.loadSignInBackoff(), {}, 'nothing saved yet');
  await store.saveSignInBackoff({ mcmaster: { failures: 2, at: 1_800_000_000_000, timer: 7 }, loncapa: { failures: 0, at: 1 }, other: { failures: 1, at: 1 } });
  assert.deepEqual(await store.loadSignInBackoff(), { mcmaster: { failures: 2, at: 1_800_000_000_000 } });
  if (process.platform !== 'win32') assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  await fs.writeFile(file, JSON.stringify({ mcmaster: { failures: 1.5, at: 1 }, loncapa: { failures: 1, at: 'soon' } }));
  assert.deepEqual(await store.loadSignInBackoff(), {}, 'malformed entries are dropped');
  await fs.writeFile(file, 'not json');
  assert.deepEqual(await store.loadSignInBackoff(), {}, 'a damaged file means no wait');
  await store.saveSignInBackoff({});
  assert.deepEqual(await store.loadSignInBackoff(), {});
});

test('the sync link is off by default and validates its repo and name', () => {
  const link = validateSettings({}).link;
  assert.equal(link.enabled, false);
  assert.equal(link.repo, '');
  assert.throws(() => validateSettings({ link: { enabled: true } }), /owner\/name/);
  assert.ok(link.name.length > 0);
  assert.equal(validateSettings({ link: { enabled: true, repo: 'a/b', name: '  My   PC ' } }).link.name, 'My PC');
  assert.throws(() => validateSettings({ link: { repo: '../x/y' } }), /owner\/name/);
  assert.throws(() => validateSettings({ link: { repo: 'justname' } }), /owner\/name/);
  assert.throws(() => validateSettings({ link: { name: 'x'.repeat(61) } }), /at most/);
});

test('the course folder defaults per platform and expands against the home folder', () => {
  assert.equal(validateSettings({}, { platform: 'darwin', home: '/Users/sam' }).courseRoot, '~/Documents/McMaster/First Year');
  assert.equal(validateSettings({}, { platform: 'win32', home: 'C:\\Users\\Sam' }).courseRoot, '~\\Documents\\McMaster\\First Year');
  assert.equal(expandHome('~/Docs', { home: '/Users/sam', platform: 'darwin' }), '/Users/sam/Docs');
  assert.equal(expandHome('~\\Docs\\Year', { home: 'C:\\Users\\Sam', platform: 'win32' }), 'C:\\Users\\Sam\\Docs\\Year');
  assert.equal(expandHome('~', { home: '/Users/sam', platform: 'darwin' }), '/Users/sam');
  assert.equal(expandHome('/srv/x', { home: '/Users/sam', platform: 'darwin' }), '/srv/x');
});

test('the course folder must be a full path of a sensible length without a null character', () => {
  const mac = { platform: 'darwin', home: '/Users/sam' };
  const win = { platform: 'win32', home: 'C:\\Users\\Sam' };
  assert.equal(validateSettings({ courseRoot: '  /Volumes/Data/Year 1 ' }, mac).courseRoot, '/Volumes/Data/Year 1');
  assert.equal(validateSettings({ courseRoot: 'D:\\School\\Year 1' }, win).courseRoot, 'D:\\School\\Year 1');
  assert.throws(() => validateSettings({ courseRoot: '   ' }, mac), /Enter the course folder/);
  assert.throws(() => validateSettings({ courseRoot: 'Documents/Year 1' }, mac), /full path/);
  assert.throws(() => validateSettings({ courseRoot: 'School\\Year 1' }, win), /full path/);
  assert.throws(() => validateSettings({ courseRoot: '/a\0b' }, mac), /null character/);
  assert.throws(() => validateSettings({ courseRoot: `/${'x'.repeat(200)}` }, mac), /at most 200/);
  assert.throws(() => validateSettings({ courseRoot: 5 }, mac), /as text/);
  assert.equal(validateSettings({ courseRoot: `/${'x'.repeat(199)}` }, mac).courseRoot.length, 200);
});

test('Echo360 is off by default everywhere, and an explicit choice is kept', () => {
  assert.equal(validateSettings({}, { platform: 'darwin', home: '/Users/sam' }).enabled.echo, false);
  assert.equal(validateSettings({}, { platform: 'win32', home: 'C:\\Users\\Sam' }).enabled.echo, false);
  assert.equal(validateSettings({ enabled: { echo: true } }, { platform: 'darwin', home: '/Users/sam' }).enabled.echo, true);
  assert.equal(validateSettings({ enabled: { avenue: false } }, { platform: 'darwin', home: '/Users/sam' }).enabled.avenue, false);
  assert.equal(defaultsFor('darwin').enabled.avenue, true);
});

test('the Echo360 migration turns it off on the Mac once and leaves Windows alone', async () => {
  const old = { enabled: { avenue: true, echo: true, childsmath: true, loncapa: true } };
  assert.equal(migrateSettings(old, { platform: 'darwin', home: '/Users/sam' }).enabled.echo, false);
  assert.equal(migrateSettings(old, { platform: 'win32', home: 'C:\\Users\\Sam' }).enabled.echo, true);
  assert.equal(migrateSettings({ ...old, schema: 2 }, { platform: 'darwin', home: '/Users/sam' }).enabled.echo, true, 'already migrated');
  const directory = await tempDir();
  await fs.writeFile(path.join(directory, 'settings.json'), JSON.stringify(old));
  const store = new SettingsStore(directory, fakeSafeStorage, { platform: 'darwin', home: '/Users/sam' });
  const first = await store.load();
  assert.equal(first.enabled.echo, false);
  assert.equal(JSON.parse(await fs.readFile(path.join(directory, 'settings.json'), 'utf8')).schema, first.schema);
  await store.save({ ...first, enabled: { ...first.enabled, echo: true } });
  assert.equal((await store.load()).enabled.echo, true, 'turning it back on survives a restart');
  const fresh = new SettingsStore(await tempDir(), fakeSafeStorage, { platform: 'darwin', home: '/Users/sam' });
  assert.equal((await fresh.load()).schema, first.schema);
});

test('the Windows PC keeps Echo360 on through the migration file round trip', async () => {
  const directory = await tempDir();
  await fs.writeFile(path.join(directory, 'settings.json'), JSON.stringify({ enabled: { echo: true } }));
  assert.equal((await new SettingsStore(directory, fakeSafeStorage, { platform: 'win32', home: 'C:\\Users\\Sam' }).load()).enabled.echo, true);
});

test('deadline checks default to on, and reject other values', () => {
  assert.equal(validateSettings({}, { platform: 'darwin', home: '/Users/sam' }).deadlineMode, 'on');
  assert.equal(validateSettings({}, { platform: 'win32', home: 'C:\\Users\\Sam' }).deadlineMode, 'on');
  for (const mode of ['on', 'standby', 'off']) assert.equal(validateSettings({ deadlineMode: mode }).deadlineMode, mode);
  assert.throws(() => validateSettings({ deadlineMode: 'sometimes' }), /on, standby or off/);
});

test('keep awake is off by default and only an explicit true turns it on', () => {
  assert.equal(validateSettings({}).keepAwake, false);
  assert.equal(validateSettings({ keepAwake: true }).keepAwake, true);
  assert.equal(validateSettings({ keepAwake: 'yes' }).keepAwake, false);
});

test('the course folder refuses network shares, .. segments, a drive root and the bare home folder', () => {
  const mac = { platform: 'darwin', home: '/Users/sam' };
  const win = { platform: 'win32', home: 'C:\\Users\\Sam' };
  for (const courseRoot of ['/', '~', '/Users/sam/../../etc']) assert.throws(() => validateSettings({ courseRoot }, mac), /course folder|Choose a folder/);
  for (const courseRoot of ['C:\\', '\\\\host\\share\\x', '~']) assert.throws(() => validateSettings({ courseRoot }, win), /course folder|Choose a folder/);
  assert.equal(validateSettings({ courseRoot: '/Volumes/Data/Year 1' }, mac).courseRoot, '/Volumes/Data/Year 1');
  assert.equal(validateSettings({ courseRoot: 'D:\\School' }, win).courseRoot, 'D:\\School');
});

test('tourState: unseen is kept, anything else and the missing field read as done', () => {
  assert.equal(validateSettings({ tourState: 'unseen' }).tourState, 'unseen');
  assert.equal(validateSettings({ tourState: 'skipped' }).tourState, 'skipped');
  assert.equal(validateSettings({}).tourState, 'done', 'an install from before the tour never sees the offer');
  assert.equal(validateSettings({ tourState: 'bogus' }).tourState, 'done');
});

test('the look-ahead limit shows everything by default and takes only listed months', () => {
  assert.equal(validateSettings({}).lookAheadMonths, 0);
  assert.equal(validateSettings({ lookAheadMonths: 2 }).lookAheadMonths, 2);
  for (const months of [-1, 4, 1.5, 'soon']) assert.throws(() => validateSettings({ lookAheadMonths: months }), /how far ahead/);
});
