'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { SETTINGS_SCHEMA, migrateSettings, validateSettings } = require('./config.cjs');

const ACCOUNTS = Object.freeze(['mcmaster', 'loncapa']);
const LINK_TOKEN_FILE = 'credentials-github.bin';
const SIGN_IN_BLOCKS = 'sign-in-blocks.json';
const SIGN_IN_BACKOFF = 'sign-in-backoff.json';
const SIGN_IN_PENDING = 'sign-in-pending.json';
const credentialFile = (account) => {
  if (!ACCOUNTS.includes(account)) throw new Error('Unknown account.');
  return `credentials-${account}.bin`;
};

const isBackoff = (entry) => Boolean(entry) && typeof entry === 'object'
  && Number.isInteger(entry.failures) && entry.failures > 0 && Number.isFinite(entry.at);

class SettingsStore {
  constructor(directory, safeStorage, { platform = process.platform, home } = {}) {
    this.directory = directory;
    this.safeStorage = safeStorage;
    this.platform = platform;
    this.home = home;
  }

  async write(name, content) {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const destination = path.join(this.directory, name);
    // A temp name per write, so two writes in flight never rename each other's half-written file.
    const temporary = `${destination}.${process.pid}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporary, content, { mode: 0o600 });
    await fs.rename(temporary, destination);
  }

  async load() {
    let loaded;
    let isOld = false;
    try {
      const raw = JSON.parse(await fs.readFile(path.join(this.directory, 'settings.json'), 'utf8'));
      isOld = !(raw?.schema >= SETTINGS_SCHEMA);
      loaded = validateSettings(migrateSettings(raw, { platform: this.platform, home: this.home }), { platform: this.platform, home: this.home });
    } catch (error) {
      if (error.code === 'ENOENT') return validateSettings({
        setupStep: 0,
        tourState: 'unseen',
        avenueCourses: [],
        appleCalendar: false,
        enabled: { avenue: false, echo: false, childsmath: false, loncapa: false },
      }, { platform: this.platform, home: this.home });
      // A malformed file must not quietly erase saved preferences.
      throw new Error('Saved settings could not be read. Check settings.json in the app data folder.');
    }
    // Written back at once, so the migration's marker is on disk and it cannot run twice.
    if (isOld) await this.write('settings.json', JSON.stringify(loaded, null, 2)).catch((error) => { this.writeBackError = error.message; });
    return loaded;
  }

  async save(settings) {
    const valid = validateSettings(settings, { platform: this.platform, home: this.home });
    await this.write('settings.json', JSON.stringify(valid, null, 2));
    return valid;
  }

  async encryptionAvailable() {
    return this.safeStorage.isAsyncEncryptionAvailable
      ? this.safeStorage.isAsyncEncryptionAvailable()
      : this.safeStorage.isEncryptionAvailable();
  }

  async savePassword(account, password) {
    if (typeof password !== 'string' || !password || password.length > 256) throw new Error('Enter a password.');
    if (!(await this.encryptionAvailable())) throw new Error('Secure storage is unavailable on this computer, so the password cannot be saved.');
    const encrypted = this.safeStorage.encryptStringAsync
      ? await this.safeStorage.encryptStringAsync(password)
      : this.safeStorage.encryptString(password);
    await this.write(credentialFile(account), encrypted);
  }

  async loadPassword(account) {
    let buffer;
    try { buffer = await fs.readFile(path.join(this.directory, credentialFile(account))); }
    catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
    if (!(await this.encryptionAvailable())) throw new Error('Unlock secure storage or enter your password again.');
    if (this.safeStorage.decryptStringAsync) {
      const { result, shouldReEncrypt } = await this.safeStorage.decryptStringAsync(buffer);
      if (shouldReEncrypt) await this.savePassword(account, result);
      return result;
    }
    return this.safeStorage.decryptString(buffer);
  }

  async hasPassword(account) {
    try { await fs.access(path.join(this.directory, credentialFile(account))); return true; }
    catch { return false; }
  }

  // Why each account's sign-in is blocked after a rejected password: Microsoft's or LON-CAPA's own message,
  // never the password. Kept apart from settings.json, which holds only what the person chose.
  async loadSignInBlocks() {
    let saved;
    try { saved = JSON.parse(await fs.readFile(path.join(this.directory, SIGN_IN_BLOCKS), 'utf8')); }
    catch { return {}; }
    if (!saved || typeof saved !== 'object') return {};
    return Object.fromEntries(ACCOUNTS.filter((account) => typeof saved[account] === 'string' && saved[account])
      .map((account) => [account, saved[account].slice(0, 400)]));
  }

  async saveSignInBlocks(blocked = {}) {
    const clean = Object.fromEntries(ACCOUNTS.map((account) => [account, typeof blocked[account] === 'string' ? blocked[account].slice(0, 400) : '']));
    await this.write(SIGN_IN_BLOCKS, JSON.stringify(clean, null, 2));
  }

  // When each account's next automatic sign-in may run after a failure, as { account: { failures, at } }.
  // The session manager checks each entry again; this only keeps unknown accounts and bad shapes out.
  async loadSignInBackoff() {
    let saved;
    try { saved = JSON.parse(await fs.readFile(path.join(this.directory, SIGN_IN_BACKOFF), 'utf8')); }
    catch { return {}; }
    if (!saved || typeof saved !== 'object') return {};
    return Object.fromEntries(ACCOUNTS.filter((account) => isBackoff(saved[account]))
      .map((account) => [account, { failures: saved[account].failures, at: saved[account].at }]));
  }

  async saveSignInBackoff(backoff = {}) {
    const clean = Object.fromEntries(ACCOUNTS.filter((account) => isBackoff(backoff[account]))
      .map((account) => [account, { failures: backoff[account].failures, at: backoff[account].at }]));
    await this.write(SIGN_IN_BACKOFF, JSON.stringify(clean, null, 2));
  }

  // Accounts whose password is going in right now, as { account: ms }. Written before every password fill;
  // one found at launch means a run was cut short, and the account is blocked. A file that is there but
  // unreadable counts as a marker for both accounts: a wrongful pause costs a re-save, a resubmission a lockout.
  async loadSignInPending() {
    let saved;
    try { saved = JSON.parse(await fs.readFile(path.join(this.directory, SIGN_IN_PENDING), 'utf8')); }
    catch (error) { return error.code === 'ENOENT' ? {} : Object.fromEntries(ACCOUNTS.map((account) => [account, 0])); }
    if (!saved || typeof saved !== 'object') return Object.fromEntries(ACCOUNTS.map((account) => [account, 0]));
    return Object.fromEntries(ACCOUNTS.filter((account) => Number.isFinite(saved[account])).map((account) => [account, saved[account]]));
  }

  async saveSignInPending(pending = {}) {
    const clean = Object.fromEntries(ACCOUNTS.filter((account) => Number.isFinite(pending[account])).map((account) => [account, pending[account]]));
    await this.write(SIGN_IN_PENDING, JSON.stringify(clean, null, 2));
  }

  async forgetPassword(account) {
    await fs.rm(path.join(this.directory, credentialFile(account)), { force: true });
  }

  // The GitHub token for the link, kept like the passwords: encrypted, its own file, never in settings.json.
  async saveLinkToken(input) {
    const token = validateLinkToken(input);
    if (!(await this.encryptionAvailable())) throw new Error('The macOS Keychain is unavailable, so the token cannot be saved.');
    const encrypted = this.safeStorage.encryptStringAsync
      ? await this.safeStorage.encryptStringAsync(token)
      : this.safeStorage.encryptString(token);
    await this.write(LINK_TOKEN_FILE, encrypted);
  }

  async loadLinkToken() {
    let buffer;
    try { buffer = await fs.readFile(path.join(this.directory, LINK_TOKEN_FILE)); }
    catch (error) { if (error.code === 'ENOENT') return ''; throw new Error('The saved token could not be read.'); }
    if (!(await this.encryptionAvailable())) throw new Error('Unlock the macOS Keychain or save the token again.');
    if (this.safeStorage.decryptStringAsync) {
      const { result, shouldReEncrypt } = await this.safeStorage.decryptStringAsync(buffer);
      if (shouldReEncrypt) await this.saveLinkToken(result);
      return result;
    }
    return this.safeStorage.decryptString(buffer);
  }

  async hasLinkToken() {
    try { await fs.access(path.join(this.directory, LINK_TOKEN_FILE)); return true; }
    catch { return false; }
  }

  async forgetLinkToken() {
    await fs.rm(path.join(this.directory, LINK_TOKEN_FILE), { force: true });
  }
}

const MAX_LINK_TOKEN = 255;
// Fine-grained tokens start github_pat_, classic ones ghp_. The charset also keeps line breaks out of the header.
const LINK_TOKEN = /^(?:github_pat_|ghp_)[A-Za-z0-9_]+$/;

// Error text never repeats the input.
function validateLinkToken(input) {
  const token = typeof input === 'string' ? input.trim() : '';
  if (!token) throw new Error('Enter a GitHub token.');
  if (token.length > MAX_LINK_TOKEN) throw new Error(`A GitHub token is at most ${MAX_LINK_TOKEN} characters.`);
  if (!LINK_TOKEN.test(token)) throw new Error('That is not a GitHub token. It should start with github_pat_ or ghp_.');
  return token;
}

module.exports = { SettingsStore, ACCOUNTS, LINK_TOKEN_FILE, validateLinkToken };
