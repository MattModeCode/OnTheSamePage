'use strict';

// Builds the app into release/ for one platform: `npm run package -- --platform darwin|win32` (default: this one).
//   darwin  OnTheSamePage-darwin-<arch>/OnTheSamePage.app (`--arch arm64|x64`, default: this computer's), zipped to
//           release/OnTheSamePage-darwin-<arch>.zip: the vendored cores, the Swift calendar helper (inside
//           Resources) and the usage texts macOS needs for Calendar. Signed with OTS_SIGN_IDENTITY or an Apple
//           identity found on this Mac, which keeps the Calendar permission across rebuilds; with neither it
//           is signed ad hoc, which is what the public release uses.
//   win32   OnTheSamePage-win32-x64/ with ffmpeg bundled (from ffmpeg-static), zipped to
//           release/OnTheSamePage-win32-x64.zip. Must run on Windows: ffmpeg-static fetches the binary of the
//           computer it is installed on.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { packager } = require('@electron/packager');
const { CLIENT_KEYS } = require('../src/connectors/providers.cjs');
const { buildWidget, writePlist } = require('./build-widget.cjs');

const root = path.join(__dirname, '..');
const CALENDAR_TEXT = 'OnTheSamePage puts assignment and midterm due dates into your course calendars.';

// An Apple identity on this Mac, or '-' (ad hoc): the Calendar permission is then asked for again after each update.
function findIdentity() {
  const listing = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
  return listing.match(/"((?:Apple Development|Developer ID Application)[^"]+)"/)?.[1] || '-';
}

const IGNORE = [/^\/assets\/(?!tray(\/|$)|icon\.png$)/, /^\/(test|release|build|helpers|ios|scripts|vendor|\.impeccable|\.git|\.github|\.claude)(\/|$)/, /\.md$/, /^\/\.gitattributes$/, /^\/package-lock\.json$/];
// SHA-256 of the pinned ffmpeg-static 5.3.0 win32-x64 binary. Empty until pinned from a CI log; OTS_FFMPEG_SHA256 overrides it.
// ffmpeg-static 5.3.0 win32-x64, as first downloaded by CI (2026-11-18); a different binary stops the package step.
const FFMPEG_WIN32_SHA256 = '04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00';
const SHA256_HEX = /^[0-9a-f]{64}$/;
const PLATFORMS = ['darwin', 'win32'];
const MAC_ARCHS = ['arm64', 'x64'];

function requestedPlatform(argv = process.argv.slice(2)) {
  const at = argv.indexOf('--platform');
  const platform = at === -1 ? process.platform : argv[at + 1];
  if (!PLATFORMS.includes(platform)) throw new Error(`--platform must be one of ${PLATFORMS.join(', ')}.`);
  return platform;
}

function requestedArch(argv = process.argv.slice(2)) {
  const at = argv.indexOf('--arch');
  const arch = at === -1 ? (process.arch === 'x64' ? 'x64' : 'arm64') : argv[at + 1];
  if (!MAC_ARCHS.includes(arch)) throw new Error(`--arch must be one of ${MAC_ARCHS.join(', ')}.`);
  return arch;
}

function connectorResources() {
  const clients = Object.fromEntries(CLIENT_KEYS.filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
  if (!Object.keys(clients).length) return [];
  const file = path.join(root, 'build', 'connector-clients.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(clients), { mode: 0o600 });
  return [file];
}

// The app shares the board with the desktop widget through an App Group, so its own signature must carry the group.
function appEntitlements(groupId) {
  const file = path.join(root, 'build', 'app.entitlements');
  const base = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(root, 'helpers', 'entitlements.plist')], { encoding: 'utf8' }));
  writePlist(file, { ...base, 'com.apple.security.application-groups': [groupId] });
  return file;
}

async function packageDarwin() {
  const arch = requestedArch();
  const identity = process.env.OTS_SIGN_IDENTITY || findIdentity();
  process.env.OTS_SIGN_IDENTITY = identity;
  process.env.OTS_ARCH = arch;
  execFileSync('node', [path.join(__dirname, 'build-core.cjs')], { stdio: 'inherit' });
  execFileSync('node', [path.join(__dirname, 'build-helper.cjs')], { stdio: 'inherit', env: process.env });
  fs.rmSync(path.join(root, 'build', 'widget-group.txt'), { force: true });
  // Widgets are optional: a failure here must not stop the app from being packaged.
  let widget = null;
  try { widget = buildWidget(identity); } catch (error) { console.warn(`Widgets skipped: ${error.message}`); }
  const entitlements = widget ? appEntitlements(widget.groupId) : path.join(root, 'helpers', 'entitlements.plist');

  const [appPath] = await packager({
    dir: root,
    out: path.join(root, 'release'),
    name: 'OnTheSamePage',
    executableName: 'OnTheSamePage',
    appBundleId: 'app.onthesamepage.desktop',
    platform: 'darwin',
    arch,
    icon: path.join(root, 'assets', 'icon'),
    overwrite: true,
    asar: true,
    prune: true,
    extraResource: [path.join(root, 'build', 'calendar-helper'), path.join(root, 'build', 'OnTheSamePageMenuBar.app'), ...(widget ? [widget.groupFile, widget.writer] : []), ...connectorResources()],
    // The extension goes in before signing, so the one signing pass seals it inside the app.
    afterCopy: widget ? [async ({ buildPath }) => {
      const plugIns = path.join(buildPath, '..', '..', 'PlugIns');
      fs.mkdirSync(plugIns, { recursive: true });
      fs.cpSync(widget.appex, path.join(plugIns, path.basename(widget.appex)), { recursive: true, verbatimSymlinks: true });
    }] : [],
    extendInfo: {
      NSCalendarsFullAccessUsageDescription: CALENDAR_TEXT,
      NSCalendarsUsageDescription: CALENDAR_TEXT,
      LSApplicationCategoryType: 'public.app-category.productivity',
    },
    ignore: IGNORE,
    // Hardened runtime refuses Calendar access silently unless the entitlement is signed in, for the app and its helper alike.
    // The widget is sandboxed and keeps its own entitlements, so it is signed with its own.
    osxSign: { identity, identityValidation: false, optionsForFile: (file) => ({ entitlements: widget && file.includes('.appex') ? widget.entitlements : entitlements }) },
  });
  const zipFile = path.join(root, 'release', `OnTheSamePage-darwin-${arch}.zip`);
  fs.rmSync(zipFile, { force: true });
  // ditto keeps the signature and symlinks that zip(1) would damage.
  execFileSync('ditto', ['-c', '-k', '--keepParent', path.join(appPath, 'OnTheSamePage.app'), zipFile], { stdio: 'inherit' });
  console.log(`Built ${appPath}/OnTheSamePage.app (signed with ${identity === '-' ? 'an ad-hoc identity' : identity}) and ${zipFile}.`);
}

// Checks the binary against the pinned hash. With no pin it prints the hash (so a CI log can supply one) and carries on.
function verifyFfmpeg(file, env = process.env, write = (text) => process.stdout.write(text)) {
  const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const expected = (env.OTS_FFMPEG_SHA256 || FFMPEG_WIN32_SHA256).trim().toLowerCase();
  if (!SHA256_HEX.test(expected)) throw new Error('The pinned ffmpeg SHA-256 must be 64 hex characters.');
  if (actual !== expected) throw new Error(`The ffmpeg binary does not match the pinned SHA-256.\n  expected ${expected}\n  found    ${actual}\nNot packaging it. Reinstall with "npm ci", or update the pin if ffmpeg-static was upgraded on purpose.`);
  write(`ffmpeg SHA-256 verified: ${actual}\n`);
  return actual;
}

// ffmpeg-static's binary goes to build/ffmpeg/, which becomes resources/ffmpeg/ in the app (see findFfmpeg).
// Its licence files travel with it.
function stageFfmpeg() {
  if (process.platform !== 'win32') throw new Error('The Windows build must run on Windows: ffmpeg-static downloads the binary of the computer it is installed on.');
  const source = require('ffmpeg-static');
  if (!source || !fs.existsSync(source)) throw new Error('ffmpeg-static has no binary. Run "npm ci" on Windows and try again.');
  verifyFfmpeg(source);
  const target = path.join(root, 'build', 'ffmpeg');
  fs.rmSync(target, { recursive: true, force: true });
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(source, path.join(target, 'ffmpeg.exe'));
  for (const suffix of ['.LICENSE', '.README']) {
    if (fs.existsSync(`${source}${suffix}`)) fs.copyFileSync(`${source}${suffix}`, path.join(target, `ffmpeg.exe${suffix}`));
  }
  return target;
}

// bsdtar from Windows itself writes the zip. Called by its full path: Git's GNU tar can come first on PATH and cannot write zip.
function zipFolder(folder, zipFile) {
  fs.rmSync(zipFile, { force: true });
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  execFileSync(fs.existsSync(tar) ? tar : 'tar', ['-a', '-c', '-f', zipFile, '-C', path.dirname(folder), path.basename(folder)], { stdio: 'inherit' });
}

async function packageWindows() {
  const ffmpeg = stageFfmpeg();
  execFileSync('node', [path.join(__dirname, 'build-core.cjs')], { stdio: 'inherit' });
  const [appPath] = await packager({
    dir: root,
    out: path.join(root, 'release'),
    name: 'OnTheSamePage',
    executableName: 'OnTheSamePage',
    platform: 'win32',
    arch: 'x64',
    icon: path.join(root, 'assets', 'icon.ico'),
    overwrite: true,
    asar: true,
    prune: true,
    extraResource: [ffmpeg, ...connectorResources()],
    ignore: IGNORE,
  });
  const zipFile = path.join(root, 'release', 'OnTheSamePage-win32-x64.zip');
  zipFolder(appPath, zipFile);
  console.log(`Built ${appPath} and ${zipFile}.`);
}

async function main() {
  const platform = requestedPlatform();
  if (platform === 'darwin') await packageDarwin(); else await packageWindows();
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exit(1); });

module.exports = { requestedPlatform, requestedArch, verifyFfmpeg };
