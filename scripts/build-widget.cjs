'use strict';

// Builds OnTheSamePageWidgets.appex, the WidgetKit extension for the Mac desktop, with swiftc (no Xcode project).
// The App Group id is TEAMID.app.onthesamepage.widgets. The Team ID comes from the signing identity at build time so
// it never appears in this public repo; the id is written to build/widget-group.txt for the app to read.
// With no real identity (ad hoc "-") nothing is built: widgets need a signed install.
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const OUT = path.join(root, 'build', 'widgets');
const APPEX = path.join(OUT, 'OnTheSamePageWidgets.appex');
const GROUP_FILE = path.join(root, 'build', 'widget-group.txt');
const BUNDLE_ID = 'app.onthesamepage.desktop.widgets';
const GROUP_SUFFIX = 'app.onthesamepage.widgets';
const MIN_MACOS = '14.0';
// The widget and its writer must match the app's architecture (package-app sets OTS_ARCH).
const TARGET_ARCH = process.env.OTS_ARCH === 'x64' ? 'x86_64' : 'arm64';

// The Team ID is the OU of the identity's certificate.
function teamIdOf(identity, run = execFileSync) {
  const pem = run('security', ['find-certificate', '-c', identity, '-p'], { encoding: 'utf8' });
  const subject = run('openssl', ['x509', '-noout', '-subject', '-nameopt', 'RFC2253'], { input: pem, encoding: 'utf8' });
  const team = /OU=([A-Z0-9]{10})\b/.exec(subject);
  if (!team) throw new Error(`No Team ID in the certificate for "${identity}".`);
  return team[1];
}

function writePlist(file, object) {
  const json = `${file}.json`;
  fs.writeFileSync(json, JSON.stringify(object));
  execFileSync('plutil', ['-convert', 'xml1', '-o', file, json]);
  fs.rmSync(json);
}

function buildWidget(identity = process.env.OTS_SIGN_IDENTITY) {
  if (process.platform !== 'darwin') return null;
  if (!identity || identity === '-') { console.log('Widgets skipped: they need a real signing identity (OTS_SIGN_IDENTITY).'); return null; }
  const groupId = `${teamIdOf(identity)}.${GROUP_SUFFIX}`;
  fs.rmSync(OUT, { recursive: true, force: true });
  const macos = path.join(APPEX, 'Contents', 'MacOS');
  fs.mkdirSync(macos, { recursive: true });

  execFileSync('swiftc', [
    '-O', '-parse-as-library', '-application-extension', '-target', `${TARGET_ARCH}-apple-macos${MIN_MACOS}`,
    '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain',
    path.join(root, 'helpers', 'widget', 'OnTheSamePageWidget.swift'),
    '-o', path.join(macos, 'OnTheSamePageWidgets'),
  ], { stdio: 'inherit' });

  const { version } = require('../package.json');
  writePlist(path.join(APPEX, 'Contents', 'Info.plist'), {
    CFBundleExecutable: 'OnTheSamePageWidgets',
    CFBundleIdentifier: BUNDLE_ID,
    CFBundleName: 'OnTheSamePage widgets',
    CFBundleDisplayName: 'OnTheSamePage',
    CFBundlePackageType: 'XPC!',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    LSMinimumSystemVersion: MIN_MACOS,
    OTSGroupID: groupId,
    NSExtension: { NSExtensionPointIdentifier: 'com.apple.widgetkit-extension' },
  });

  const entitlements = path.join(OUT, 'widget.entitlements');
  writePlist(entitlements, { 'com.apple.security.app-sandbox': true, 'com.apple.security.application-groups': [groupId] });
  execFileSync('codesign', ['--force', '--options', 'runtime', '--entitlements', entitlements, '--sign', identity, APPEX], { stdio: 'inherit' });

  // The helper that writes the snapshot into the group container; it needs the group entitlement of its own.
  const writer = path.join(OUT, 'widget-writer');
  execFileSync('swiftc', ['-O', '-target', `${TARGET_ARCH}-apple-macos${MIN_MACOS}`, path.join(root, 'helpers', 'widget', 'widget-writer.swift'), '-o', writer], { stdio: 'inherit' });
  const writerEntitlements = path.join(OUT, 'writer.entitlements');
  writePlist(writerEntitlements, { 'com.apple.security.application-groups': [groupId] });
  execFileSync('codesign', ['--force', '--options', 'runtime', '--entitlements', writerEntitlements, '--sign', identity, '--identifier', `${BUNDLE_ID}.writer`, writer], { stdio: 'inherit' });

  fs.writeFileSync(GROUP_FILE, groupId);
  console.log(`Built ${path.relative(root, APPEX)} (signed with ${identity}).`);
  return { appex: APPEX, groupId, groupFile: GROUP_FILE, writer, entitlements };
}

if (require.main === module) {
  try { buildWidget(); } catch (error) { console.error(error.message); process.exit(1); }
}

module.exports = { buildWidget, teamIdOf, writePlist, GROUP_SUFFIX };
