'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const { startMenuBar } = require('../src/menu-bar.cjs');

function start(options = {}) {
  const calls = [];
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  const started = startMenuBar({
    resources: '/res', tooltip: 'Hint', exists: () => true,
    spawn: (file, args) => { calls.push(['spawn', file, ...args]); return child; },
    onClick: (bounds) => calls.push(['click', bounds]), onOpen: () => calls.push(['open']),
    onQuit: () => calls.push(['quit']), onExit: () => calls.push(['exit']), ...options,
  });
  return { started, child, calls };
}

test('the menu bar helper reports clicks with the icon bounds, and the menu actions', async () => {
  const { started, child, calls } = start();
  const bounds = { x: 10, y: 0, width: 38, height: 33 };
  child.stdout.write(`${JSON.stringify({ action: 'click', bounds })}\n{"action":"op`);
  child.stdout.end('en"}\n{"action":"quit"}\n');
  await once(child.stdout, 'close');
  assert.equal(started, true);
  assert.deepEqual(calls, [
    ['spawn', path.join('/res', 'OnTheSamePageMenuBar.app', 'Contents', 'MacOS', 'OnTheSamePageMenuBar'), 'Hint'],
    ['click', bounds], ['open'], ['quit'],
  ]);
});

test('a helper that fails reports it once, and a build without one starts nothing', () => {
  const { child, calls } = start();
  child.emit('error', new Error('ENOENT'));
  child.emit('exit', 1);
  assert.deepEqual(calls.slice(1), [['exit']]);
  const missing = start({ exists: () => false });
  assert.equal(missing.started, false);
  assert.deepEqual(missing.calls, []);
});
