'use strict';

// Compiles the Swift calendar helper. The Info.plist is embedded so macOS can show its
// usage text, and the signature uses OTS_SIGN_IDENTITY so the Calendar grant survives rebuilds.
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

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
