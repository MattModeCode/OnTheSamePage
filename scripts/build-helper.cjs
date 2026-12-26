'use strict';

// Compiles the two Swift helpers.
// Calendar: the Info.plist is embedded so macOS can show its
// usage text, and the signature uses OTS_SIGN_IDENTITY so the Calendar grant survives rebuilds.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

const { writePlist } = require('./build-widget.cjs');

const root = path.join(__dirname, '..');
const out = path.join(root, 'build', 'calendar-helper');
const identity = process.env.OTS_SIGN_IDENTITY || '-';
const arch = process.env.OTS_ARCH === 'x64' ? 'x86_64' : process.env.OTS_ARCH === 'arm64' ? 'arm64' : null;

fs.mkdirSync(path.dirname(out), { recursive: true });
execFileSync('swiftc', [
  ...(arch ? ['-target', `${arch}-apple-macos14.0`] : []),
  '-O', path.join(root, 'helpers', 'calendar-helper.swift'), '-o', out,
  '-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__info_plist', '-Xlinker', path.join(root, 'helpers', 'Info.plist'),
], { stdio: 'inherit' });
execFileSync('codesign', ['--force', '--options', 'runtime', '--entitlements', path.join(root, 'helpers', 'entitlements.plist'), '--sign', identity, '--identifier', 'app.onthesamepage.desktop.calendar-helper', out], { stdio: 'inherit' });
console.log(`Built ${path.relative(root, out)} (signed with ${identity === '-' ? 'an ad-hoc identity; set OTS_SIGN_IDENTITY for a stable one' : identity}).`);

// Menu bar icon: a small app of its own, so macOS keeps its menu bar permission apart from the main app's.
const MIN_MACOS = '14.0';
const { version } = require('../package.json');
const menuBar = path.join(root, 'build', 'OnTheSamePageMenuBar.app');
const contents = path.join(menuBar, 'Contents');
fs.rmSync(menuBar, { recursive: true, force: true });
for (const folder of ['MacOS', 'Resources']) fs.mkdirSync(path.join(contents, folder), { recursive: true });
execFileSync('swiftc', [
  '-O', '-target', `${arch || (process.arch === 'x64' ? 'x86_64' : 'arm64')}-apple-macos${MIN_MACOS}`,
  path.join(root, 'helpers', 'menu-bar.swift'), '-o', path.join(contents, 'MacOS', 'OnTheSamePageMenuBar'),
], { stdio: 'inherit' });
for (const image of ['trayTemplate.png', 'trayTemplate@2x.png']) fs.copyFileSync(path.join(root, 'assets', 'tray', image), path.join(contents, 'Resources', image));
fs.copyFileSync(path.join(root, 'assets', 'icon.icns'), path.join(contents, 'Resources', 'icon.icns'));
writePlist(path.join(contents, 'Info.plist'), {
  CFBundleIdentifier: 'app.onthesamepage.menubar',
  CFBundleExecutable: 'OnTheSamePageMenuBar',
  CFBundleName: 'OnTheSamePage menu bar',
  CFBundleDisplayName: 'OnTheSamePage menu bar',
  CFBundleIconFile: 'icon',
  CFBundlePackageType: 'APPL',
  CFBundleShortVersionString: version,
  CFBundleVersion: version,
  LSMinimumSystemVersion: MIN_MACOS,
  LSUIElement: true,
});
execFileSync('codesign', ['--force', '--options', 'runtime', '--sign', identity, menuBar], { stdio: 'inherit' });
console.log(`Built ${path.relative(root, menuBar)}.`);
