'use strict';

// macOS asks for Calendar access on behalf of the app that launches the helper, which in
// development is Electron itself. This adds the usage text to that bundle's Info.plist and
// signs it again so the system prompt can appear. `npm ci` restores the original.
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const bundle = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'Electron.app');
const plist = path.join(bundle, 'Contents', 'Info.plist');
const identity = process.env.OTS_SIGN_IDENTITY || '-';
const TEXT = 'OnTheSamePage puts assignment and midterm due dates into your course calendars.';

for (const key of ['NSCalendarsFullAccessUsageDescription', 'NSCalendarsUsageDescription']) {
  execFileSync('plutil', ['-replace', key, '-string', TEXT, plist]);
}
execFileSync('codesign', ['--force', '--deep', '--sign', identity, bundle], { stdio: 'inherit' });
console.log('Electron can now ask for Calendar access. Quit and reopen the app, then press Allow access in Settings.');
