'use strict';

// Finds the Claude Code and Codex CLIs and the environment they run with. Never goes through a shell: the schema and
// prompt travel as separate arguments, and the pasted text goes only on stdin. Every input
// (platform, env, fs, `where`) is injected, so tests run the same on any computer.

const fs = require('node:fs');
const os = require('node:os');
const nodePath = require('node:path');
const { execFileSync } = require('node:child_process');

const POSIX_ENV = ['HOME', 'USER', 'LANG', 'TMPDIR', 'CODEX_HOME'];
const WINDOWS_ENV = [
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT',
  'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'COMPUTERNAME', 'ComSpec', 'COMSPEC',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CLAUDE_CODE_GIT_BASH_PATH',
  'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'ANTHROPIC_API_KEY', 'CODEX_HOME',
];
// Where each CLI keeps its npm package, and the script that needs node when the package has no native binary.
const TOOLS = Object.freeze({
  claude: { label: 'Claude Code', exe: 'claude', npm: ['node_modules', '@anthropic-ai', 'claude-code'], script: ['cli.js'], nativeBin: ['bin', 'claude.exe'], dirs: ['.claude/local'], install: 'https://claude.com/product/claude-code' },
  codex: { label: 'Codex', exe: 'codex', npm: ['node_modules', '@openai', 'codex'], script: ['bin', 'codex.js'], nativeBin: null, dirs: [], install: 'https://developers.openai.com/codex/cli' },
});
const WHERE_TIMEOUT_MS = 5000;

const platformPath = (platform) => (platform === 'win32' ? nodePath.win32 : nodePath.posix);

function nativeCandidates({ platform, env, home }, name = 'claude') {
  const p = platformPath(platform);
  const tool = TOOLS[name];
  if (platform === 'win32') {
    const profile = env.USERPROFILE || home;
    return [
      profile && p.join(profile, '.local', 'bin', `${name}.exe`),
      env.LOCALAPPDATA && p.join(env.LOCALAPPDATA, 'Programs', name, `${name}.exe`),
    ].filter(Boolean);
  }
  return [p.join(home, '.local/bin', name), ...tool.dirs.map((dir) => p.join(home, dir, name)), `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`];
}

const shimCandidates = ({ platform, env }, name = 'claude') => (platform === 'win32' && env.APPDATA ? [nodePath.win32.join(env.APPDATA, 'npm', `${name}.cmd`)] : []);

// An npm shim (claude.cmd) cannot be started without a shell on current Node. Its package holds either a native
// binary or cli.js; the second needs node itself, which is looked up the same way.
function resolveShim(shim, { exists, platform, env, run }, name = 'claude') {
  const p = platformPath(platform);
  const tool = TOOLS[name];
  const packageDir = p.join(p.dirname(shim), ...tool.npm);
  const native = tool.nativeBin && p.join(packageDir, ...tool.nativeBin);
  if (native && exists(native)) return { file: native, prefix: [] };
  const script = p.join(packageDir, ...tool.script);
  if (!exists(script)) return null;
  const node = [p.join(p.dirname(shim), 'node.exe'), ...pathHitsFor('node', { platform, env, run })].find((candidate) => candidate.toLowerCase().endsWith('.exe') && exists(candidate));
  return node ? { file: node, prefix: [script] } : null;
}

// `where` prints one hit per line with CRLF endings; a line that is not an absolute path is ignored.
// `where` searches the current directory and relative PATH entries. Trust only explicitly absolute PATH folders.
const lowered = (value) => nodePath.win32.normalize(value).replace(/[\\/]+$/, '').toLowerCase();
function pathHitsFor(name, { platform, env, run }) {
  if (platform !== 'win32') return [];
  let hits;
  try {
    const output = run(nodePath.win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'where.exe'), [name], { encoding: 'utf8', timeout: WHERE_TIMEOUT_MS, windowsHide: true });
    hits = String(output).split(/\r?\n/).map((line) => line.trim()).filter((line) => nodePath.win32.isAbsolute(line));
  } catch { return []; }
  const onPath = new Set(String(env.PATH ?? env.Path ?? '').split(';').map((entry) => entry.trim().replace(/^"|"$/g, '')).filter((entry) => nodePath.win32.isAbsolute(entry)).map(lowered));
  return hits.filter((hit) => onPath.has(lowered(nodePath.win32.dirname(hit))));
}

// { file, prefix }: spawn(file, [...prefix, ...args]). Throws when nothing usable is installed.
function findBinary(name, { platform = process.platform, env = process.env, home = env.HOME || os.homedir(), exists = fs.existsSync, run = execFileSync } = {}) {
  const tool = TOOLS[name];
  const context = { platform, env, home };
  const hits = pathHitsFor(name, { ...context, run });
  const exes = [...nativeCandidates(context, name), ...hits.filter((hit) => hit.toLowerCase().endsWith('.exe'))];
  const native = exes.find((candidate) => exists(candidate));
  if (native) return { file: native, prefix: [] };
  if (platform !== 'win32') throw new Error(`${tool.label} is not installed.`);
  const shims = [...shimCandidates(context, name), ...hits.filter((hit) => hit.toLowerCase().endsWith('.cmd'))];
  for (const shim of shims.filter((candidate) => exists(candidate))) {
    const resolved = resolveShim(shim, { exists, platform, env, run }, name);
    if (resolved) return resolved;
  }
  throw new Error(`${tool.label} is not installed (or only as a .cmd shim that cannot be started safely).`);
}

const findClaude = (options) => findBinary('claude', options);
const findCodex = (options) => findBinary('codex', options);

function childEnvironment({ platform = process.platform, env = process.env, home = env.HOME || os.homedir() } = {}) {
  if (platform === 'win32') {
    const clean = {};
    for (const key of [...WINDOWS_ENV, 'PATH', 'Path', 'LANG']) if (env[key]) clean[key] = env[key];
    return clean;
  }
  const clean = { PATH: [nodePath.join(home, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].join(nodePath.delimiter) };
  for (const key of POSIX_ENV) if (env[key]) clean[key] = env[key];
  return clean;
}

module.exports = { TOOLS, findBinary, findClaude, findCodex, childEnvironment, nativeCandidates, pathHitsFor };
