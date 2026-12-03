'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { downloadWithFfmpeg, findFfmpeg } = require('../src/sync/echo/ffmpeg.cjs');

function fakeSpawn({ code = 0, stderr = '', fail } = {}) {
  const calls = [];
  const spawn = (command, args) => {
    calls.push({ command, args });
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = (signal) => { calls.push({ killed: signal }); };
    setImmediate(() => {
      if (fail) { child.emit('error', new Error(fail)); return; }
      if (stderr) child.stderr.emit('data', stderr);
      child.emit('close', code);
    });
    return child;
  };
  return { spawn, calls };
}

test('copies the stream without re-encoding and scopes the session cookie to its domain', async () => {
  const { spawn, calls } = fakeSpawn();
  const cookies = [{ name: 'a', value: 'b', domain: '.echo360.ca', path: '/' }, { name: 'bad', value: 'x\r\nHost: evil', domain: '.echo360.ca' }];
  await downloadWithFfmpeg({ url: 'https://cdn/x.m3u8', file: '/tmp/a.mp4.part', cookies, ffmpegPath: '/bin/ffmpeg', spawn });
  const { args } = calls[0];
  assert.deepEqual(args.slice(args.indexOf('-c'), args.indexOf('-c') + 2), ['-c', 'copy']);
  assert.equal(args[args.indexOf('-cookies') + 1], 'a=b; path=/; domain=.echo360.ca;\n');
  assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'https,tls,tcp,crypto,hls');
  assert.ok(!args.some((arg) => arg.startsWith('Cookie:')), 'no blanket cookie header');
  assert.equal(args[args.indexOf('-f') + 1], 'mp4');
  assert.equal(args.at(-1), '/tmp/a.mp4.part');
});

test('reports ffmpeg output when it exits with an error', async () => {
  const { spawn } = fakeSpawn({ code: 1, stderr: '403 Forbidden' });
  await assert.rejects(downloadWithFfmpeg({ url: 'https://cdn/x.m3u8', file: 'f', ffmpegPath: '/bin/ffmpeg', spawn }), /exited with 1: 403 Forbidden/);
});

test('reports a binary that cannot start', async () => {
  const { spawn } = fakeSpawn({ fail: 'spawn ENOENT' });
  await assert.rejects(downloadWithFfmpeg({ url: 'https://cdn/x.m3u8', file: 'f', ffmpegPath: '/bin/ffmpeg', spawn }), /could not start/);
});

test('says how to install ffmpeg on the Mac, and finds it in the usual places', () => {
  const none = () => false;
  assert.throws(() => findFfmpeg({ platform: 'darwin', exists: none, resources: undefined }), /brew install ffmpeg/);
  assert.equal(findFfmpeg({ platform: 'darwin', exists: (c) => c === '/usr/local/bin/ffmpeg', resources: undefined }), '/usr/local/bin/ffmpeg');
});

test('the copy bundled with the app wins over the system one', () => {
  const found = findFfmpeg({ platform: 'darwin', resources: '/Applications/App/Resources', exists: () => true });
  assert.equal(found, '/Applications/App/Resources/ffmpeg/ffmpeg');
  const win = findFfmpeg({ platform: 'win32', resources: 'C:\\App\\resources', exists: () => true, run: () => assert.fail('where must not run when the bundled copy exists') });
  assert.equal(win, 'C:\\App\\resources\\ffmpeg\\ffmpeg.exe');
});

const whereOutput = (...hits) => () => `${hits.join('\r\n')}\r\n`;

test('on Windows ffmpeg is found on PATH, and says what to do when it is not', () => {
  const env = { SystemRoot: 'C:\\Windows', PATH: 'C:\\Tools;C:\\Windows' };
  const exists = (file) => file === 'C:\\Tools\\ffmpeg.exe';
  assert.equal(findFfmpeg({ platform: 'win32', resources: undefined, env, cwd: 'C:\\Users\\Sam', exists, run: whereOutput('C:\\Tools\\ffmpeg.exe') }), 'C:\\Tools\\ffmpeg.exe');
  assert.throws(() => findFfmpeg({ platform: 'win32', resources: undefined, env, cwd: 'C:\\Users\\Sam', exists: () => false, run: whereOutput() }), /Reinstall OnTheSamePage.*PATH/);
  assert.throws(() => findFfmpeg({ platform: 'win32', resources: undefined, env, cwd: 'C:\\Users\\Sam', exists: () => true, run: () => { throw new Error('no where'); } }), /Reinstall OnTheSamePage/);
});

test('on Windows a hit inside the current folder is ignored unless that folder is on PATH', () => {
  const env = { SystemRoot: 'C:\\Windows', PATH: 'C:\\Tools' };
  const exists = () => true;
  const planted = 'C:\\Work\\Downloads\\ffmpeg.exe';
  const args = { platform: 'win32', resources: undefined, exists, run: whereOutput(planted, 'C:\\Tools\\ffmpeg.exe') };
  assert.equal(findFfmpeg({ ...args, env, cwd: 'C:\\Work\\Downloads' }), 'C:\\Tools\\ffmpeg.exe');
  assert.throws(() => findFfmpeg({ ...args, env, cwd: 'C:\\Work\\Downloads', run: whereOutput(planted) }), /Reinstall/);
  assert.equal(findFfmpeg({ ...args, env: { ...env, PATH: 'C:\\Work\\Downloads' }, cwd: 'C:\\Work\\Downloads', run: whereOutput(planted) }), planted);
});

test('a timed-out ffmpeg is killed with SIGKILL on the Mac and a plain kill on Windows', async () => {
  for (const [platform, signal] of [['darwin', 'SIGKILL'], ['win32', undefined]]) {
    const calls = [];
    const spawn = () => { const child = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = (s) => calls.push(s); return child; };
    await assert.rejects(downloadWithFfmpeg({ url: 'https://cdn/x.m3u8', file: 'f', ffmpegPath: 'x', spawn, timeoutMs: 5, platform }), /took longer/);
    assert.deepEqual(calls, [signal]);
  }
});

test('refuses a recording address that is not https', async () => {
  const { spawn, calls } = fakeSpawn();
  await assert.rejects(downloadWithFfmpeg({ url: 'file:///etc/passwd', file: 'f', ffmpegPath: '/bin/ffmpeg', spawn }), /must use https/);
  await assert.rejects(downloadWithFfmpeg({ url: 'concat:a|b', file: 'f', ffmpegPath: '/bin/ffmpeg', spawn }), /https|valid URL/);
  assert.equal(calls.length, 0);
});

test('a leading-dot cookie also reaches a playlist on the bare host, and unsafe cookies are reported', async () => {
  const { spawn, calls } = fakeSpawn();
  const warnings = [];
  const cookies = [{ name: 'a', value: 'b', domain: '.echo360.ca', path: '/' }, { name: 'c', value: 'x y', domain: '.echo360.ca' }];
  await downloadWithFfmpeg({ url: 'https://echo360.ca/x.m3u8', file: 'f', cookies, ffmpegPath: '/bin/ffmpeg', spawn, onWarning: (text) => warnings.push(text) });
  const { args } = calls[0];
  assert.equal(args[args.indexOf('-cookies') + 1], 'a=b; path=/; domain=.echo360.ca;\na=b; path=/; domain=echo360.ca;\n');
  assert.equal(warnings.length, 1);
});
