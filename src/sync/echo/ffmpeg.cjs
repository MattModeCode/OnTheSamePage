'use strict';

const { spawn: nodeSpawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const nodePath = require('node:path');
const { pathHitsFor } = require('./windows-path.cjs');

// A packaged app does not inherit the shell PATH, so the usual install spots are tried directly.
const MAC_CANDIDATES = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'];
const TIMEOUT_MS = 45 * 60 * 1000;
const STDERR_LIMIT = 600;

const MAC_ERROR = 'ffmpeg is not installed. Run "brew install ffmpeg" and sync again.';
const WINDOWS_ERROR = 'ffmpeg was not found. Reinstall OnTheSamePage, or put ffmpeg on your PATH, and sync again.';

// The copy shipped inside the app comes first, then the usual places for the platform. `where` finds
// ffmpeg on a Windows PATH; a hit inside the current folder is ignored unless that folder is on PATH too.
function findFfmpeg({ platform = process.platform, exists = fs.existsSync, resources = process.resourcesPath, env = process.env, run = execFileSync, cwd = process.cwd() } = {}) {
  const isWindows = platform === 'win32';
  const p = isWindows ? nodePath.win32 : nodePath.posix;
  const bundled = resources ? p.join(resources, 'ffmpeg', isWindows ? 'ffmpeg.exe' : 'ffmpeg') : null;
  if (bundled && exists(bundled)) return bundled;
  const fallbacks = isWindows ? pathHitsFor('ffmpeg', { platform, env, run, cwd }).filter((hit) => hit.toLowerCase().endsWith('.exe')) : MAC_CANDIDATES;
  const found = fallbacks.find((candidate) => exists(candidate));
  if (!found) throw new Error(isWindows ? WINDOWS_ERROR : MAC_ERROR);
  return found;
}

// Copies the HLS stream into an mp4 without re-encoding, so a lecture costs seconds of CPU.
// Session cookies go to ffmpeg as Set-Cookie lines with their domain, which ffmpeg matches as a host suffix,
// so an unrelated host never receives them; only the network protocols HLS needs are allowed for the input.
const PROTOCOLS = 'https,tls,tcp,crypto,hls';
const COOKIE_SAFE = /^[^\s;,\r\n]*$/;

const isSafeCookie = (cookie) => Boolean(cookie.name && cookie.domain)
  && [cookie.name, cookie.value, cookie.domain, cookie.path ?? '/'].every((part) => COOKIE_SAFE.test(String(part ?? '')));

// ffmpeg matches the domain as a plain suffix, so a leading-dot cookie would miss the bare host;
// such a cookie gets a second line without the dot when the playlist is on that bare host.
function cookieLines(cookies, host) {
  return cookies.filter(isSafeCookie).flatMap((cookie) => {
    const line = (domain) => `${cookie.name}=${cookie.value}; path=${cookie.path || '/'}; domain=${domain};\n`;
    const bare = cookie.domain.replace(/^\./, '');
    return cookie.domain.startsWith('.') && host === bare ? [line(cookie.domain), line(bare)] : [line(cookie.domain)];
  }).join('');
}

function checkedUrl(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('The recording address is not a valid URL.'); }
  if (parsed.protocol !== 'https:') throw new Error('The recording address must use https.');
  return parsed.href;
}

function downloadWithFfmpeg({ url, file, cookies = [], ffmpegPath = findFfmpeg(), spawn = nodeSpawn, timeoutMs = TIMEOUT_MS, platform = process.platform, onWarning = () => {} }) {
  let input;
  try { input = checkedUrl(url); } catch (error) { return Promise.reject(error); }
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', PROTOCOLS];
  const lines = cookieLines(cookies, new URL(input).hostname);
  const dropped = cookies.filter((cookie) => !isSafeCookie(cookie)).length;
  if (dropped) onWarning(`${dropped} session cookie(s) had characters ffmpeg cannot take and were left out.`);
  if (lines) args.push('-cookies', lines);
  // The output name ends in .part while it is written, so the container is named explicitly.
  args.push('-i', input, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-f', 'mp4', file);

  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => { child.kill(platform === 'win32' ? undefined : 'SIGKILL'); reject(new Error('ffmpeg took longer than 45 minutes and was stopped.')); }, timeoutMs);
    child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk).slice(-STDERR_LIMIT); });
    child.on('error', (error) => { clearTimeout(timer); reject(new Error(`ffmpeg could not start: ${error.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim() || 'no details'}`));
    });
  });
}

module.exports = { downloadWithFfmpeg, findFfmpeg };
