#!/usr/bin/env node
'use strict';

// ots: a thin client for the local API of the running app. It reads the bearer token and the port
// from the app's data folder and never prints the token.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TOKEN_FILE } = require('./board/token.cjs');
const { DEFAULTS } = require('./config.cjs');

const APP_FOLDER = 'OnTheSamePage';
const HOST = '127.0.0.1';
const SOURCES = ['avenue', 'echo', 'childsmath', 'loncapa'];
const REQUEST_TIMEOUT_MS = 15 * 1000;
const USAGE = `Usage:
  ots status [--json]
  ots cards [--since ISO] [--json]
  ots sync <${SOURCES.join('|')}> [--json]
  ots add --title TITLE [--course COURSE] [--due ISO] [--json]`;

class CliError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

function dataDirectory({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (env.OTS_DATA_DIR) return env.OTS_DATA_DIR;
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', APP_FOLDER);
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_FOLDER);
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_FOLDER);
}

function readToken(directory) {
  try {
    const token = fs.readFileSync(path.join(directory, TOKEN_FILE), 'utf8').trim();
    if (token) return token;
  } catch (error) {
    if (error.code !== 'ENOENT') throw new CliError('The API token could not be read.');
  }
  throw new CliError('No API token found. Start OnTheSamePage once, then try again.');
}

function readPort(directory) {
  try {
    const port = Number(JSON.parse(fs.readFileSync(path.join(directory, 'settings.json'), 'utf8')).apiPort);
    if (Number.isInteger(port) && port >= 1024 && port <= 65535) return port;
  } catch { /* no settings yet: the app's default port */ }
  return DEFAULTS.apiPort;
}

// Flags are `--name value`, except the boolean --json. Anything else is a positional argument.
function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') { flags.json = true; continue; }
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new CliError(`${arg} needs a value.`, 2);
    flags[arg.slice(2)] = value;
    i += 1;
  }
  return { flags, positional };
}

function assertFlags(flags, allowed) {
  const unknown = Object.keys(flags).filter((name) => name !== 'json' && !allowed.includes(name));
  if (unknown.length) throw new CliError(`Unknown option --${unknown[0]}.\n${USAGE}`, 2);
}

async function request({ directory, fetchFn, method, route, body }) {
  const token = readToken(directory);
  const port = readPort(directory);
  let response;
  try {
    response = await fetchFn(`http://${HOST}:${port}${route}`, {
      method, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new CliError('OnTheSamePage is not running. Open the app and try again.');
  }
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) throw new CliError('The app did not accept the API token.');
  if (!response.ok) throw new CliError(String(payload.error || `The app answered ${response.status}.`).slice(0, 200));
  return payload;
}

const pad = (rows) => {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => String(row[column]).length)));
  return rows.map((row) => row.map((cell, column) => String(cell).padEnd(widths[column])).join('  ').trimEnd()).join('\n');
};
const when = (iso) => (iso ? iso.slice(0, 16).replace('T', ' ') : '-');

const render = {
  status: ({ sources }) => pad([['SOURCE', 'STATE', 'LAST OK', 'BY'], ...Object.entries(sources).map(([name, s]) => [name, s.state, when(s.lastOkAt), s.syncedBy || '-'])]),
  cards: ({ cards }) => (cards.length ? pad([['DUE', 'LANE', 'COURSE', 'TITLE'], ...cards.map((c) => [when(c.dueAt), c.lane, c.course || '-', c.title])]) : 'No cards.'),
  sync: ({ source }) => `Asked ${source} to sync.`,
  add: ({ card }) => `Added "${card.title}"${card.dueAt ? ` due ${when(card.dueAt)}` : ''}.`,
};

const COMMANDS = {
  status: { allowed: [], build: () => ({ method: 'GET', route: '/status' }) },
  cards: {
    allowed: ['since'],
    build: ({ flags }) => ({ method: 'GET', route: `/cards${flags.since ? `?since=${encodeURIComponent(flags.since)}` : ''}` }),
  },
  sync: {
    allowed: [],
    build: ({ positional }) => {
      if (!SOURCES.includes(positional[0])) throw new CliError(`Choose a source: ${SOURCES.join(', ')}.`, 2);
      return { method: 'POST', route: `/sync/${positional[0]}` };
    },
  },
  add: {
    allowed: ['title', 'course', 'due'],
    build: ({ flags }) => {
      if (!flags.title) throw new CliError('add needs --title.', 2);
      return { method: 'POST', route: '/cards', body: { title: flags.title, ...(flags.course ? { course: flags.course } : {}), ...(flags.due ? { dueAt: flags.due } : {}) } };
    },
  },
};

async function run(argv, { env = process.env, platform = process.platform, home = os.homedir(), fetchFn = globalThis.fetch, out = (text) => process.stdout.write(`${text}\n`), err = (text) => process.stderr.write(`${text}\n`) } = {}) {
  try {
    const { flags, positional } = parseArgs(argv);
    const command = COMMANDS[positional[0]];
    if (!command) throw new CliError(USAGE, 2);
    assertFlags(flags, command.allowed);
    const args = { flags, positional: positional.slice(1) };
    const payload = await request({ directory: dataDirectory({ env, platform, home }), fetchFn, ...command.build(args) });
    out(flags.json ? JSON.stringify(payload, null, 2) : render[positional[0]](payload));
    return 0;
  } catch (error) {
    if (!(error instanceof CliError)) err('ots: something went wrong.');
    else err(error.code === 2 ? error.message : `ots: ${error.message}`);
    return error instanceof CliError ? error.code : 1;
  }
}

if (require.main === module) run(process.argv.slice(2)).then((code) => { process.exitCode = code; });

module.exports = { run, dataDirectory, parseArgs, request };
