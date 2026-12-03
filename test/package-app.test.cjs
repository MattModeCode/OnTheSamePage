'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { verifyFfmpeg } = require('../scripts/package-app.cjs');

function fakeBinary() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ots-ffmpeg-'));
  const file = path.join(dir, 'ffmpeg.exe');
  fs.writeFileSync(file, 'pretend binary');
  return { file, hash: crypto.createHash('sha256').update('pretend binary').digest('hex') };
}

test('without an override the built-in pin is enforced', () => {
  const { file, hash } = fakeBinary();
  assert.throws(() => verifyFfmpeg(file, {}, () => {}), (error) => error.message.includes(hash) && error.message.includes('04e1307997530f9c'));
});

test('a matching pin passes, in any case', () => {
  const { file, hash } = fakeBinary();
  assert.equal(verifyFfmpeg(file, { OTS_FFMPEG_SHA256: hash.toUpperCase() }, () => {}), hash);
});

test('a mismatched pin fails the package step with both hashes', () => {
  const { file, hash } = fakeBinary();
  const wrong = 'a'.repeat(64);
  assert.throws(() => verifyFfmpeg(file, { OTS_FFMPEG_SHA256: wrong }, () => {}), (error) => error.message.includes(wrong) && error.message.includes(hash));
});

test('a malformed pin is refused', () => {
  const { file } = fakeBinary();
  assert.throws(() => verifyFfmpeg(file, { OTS_FFMPEG_SHA256: 'nope' }, () => {}), /64 hex/);
});
