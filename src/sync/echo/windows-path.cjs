'use strict';

const nodePath = require('node:path');
const WHERE_TIMEOUT_MS = 5000;

// `where` prints one hit per line with CRLF endings; a line that is not an absolute path is ignored.
// `where` searches the current directory first, so a hit there is ignored unless that directory is on PATH too
// (a planted executable in a folder the app was started from must not run). Hits in absolute PATH folders come first.
const lowered = (value) => nodePath.win32.normalize(value).replace(/[\\/]+$/, '').toLowerCase();
function pathHitsFor(name, { platform, env, run, cwd }) {
  if (platform !== 'win32') return [];
  let hits;
  try {
    const output = run(nodePath.win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'where.exe'), [name], { encoding: 'utf8', timeout: WHERE_TIMEOUT_MS, windowsHide: true });
    hits = String(output).split(/\r?\n/).map((line) => line.trim()).filter((line) => nodePath.win32.isAbsolute(line));
  } catch { return []; }
  const onPath = new Set(String(env.PATH ?? env.Path ?? '').split(';').map((entry) => entry.trim().replace(/^"|"$/g, '')).filter((entry) => nodePath.win32.isAbsolute(entry)).map(lowered));
  const inPath = (hit) => onPath.has(lowered(nodePath.win32.dirname(hit)));
  const here = cwd && nodePath.win32.isAbsolute(cwd) ? lowered(cwd) : null;
  const inCwd = (hit) => here !== null && (lowered(hit).startsWith(`${here}\\`));
  const kept = hits.filter((hit) => inPath(hit) || !inCwd(hit));
  return [...kept.filter(inPath), ...kept.filter((hit) => !inPath(hit))];
}

module.exports = { pathHitsFor };
