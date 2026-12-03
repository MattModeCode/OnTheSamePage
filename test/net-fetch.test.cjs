'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createNetFetch, toHeaders } = require('../src/net-fetch.cjs');

// A stand-in for Electron's net module: each request replays the scripted redirects, then one response.
function fakeNet({ redirects = [], status = 200, headers = {}, chunks = [] } = {}) {
  const made = [];
  return {
    made,
    request(options) {
      const request = new EventEmitter();
      const record = { options, headers: {}, written: [], aborted: false };
      made.push(record);
      let hop = 0;
      const next = () => {
        if (hop < redirects.length) { const to = redirects[hop++]; setImmediate(() => request.emit('redirect', 302, 'GET', to)); return; }
        setImmediate(() => {
          const message = new EventEmitter();
          message.statusCode = status; message.statusMessage = ''; message.headers = headers;
          request.emit('response', message);
          setImmediate(() => { for (const chunk of chunks) message.emit('data', Buffer.from(chunk)); message.emit('end'); });
        });
      };
      request.setHeader = (name, value) => { record.headers[name] = value; };
      request.write = (data) => record.written.push(String(data));
      request.followRedirect = next;
      request.abort = () => { record.aborted = true; };
      request.end = next;
      return request;
    },
  };
}

test('the response carries the final address after redirects', async () => {
  const net = fakeNet({ redirects: ['https://www.childsmath.ca/?disconnect=1'], headers: { 'content-type': 'text/html' }, chunks: ['<a href="main_login.php">'] });
  const response = await createNetFetch(net)({}, 'https://www.childsmath.ca/childsa/forms/main_intro.php');
  assert.equal(response.url, 'https://www.childsmath.ca/?disconnect=1');
  assert.equal(response.redirected, true);
  assert.equal(response.headers.get('content-type'), 'text/html');
  assert.equal(await response.text(), '<a href="main_login.php">');
  assert.equal(net.made[0].options.redirect, 'manual');
  assert.equal(net.made[0].options.useSessionCookies, true);
});

test('without redirects the address is the one asked for', async () => {
  const response = await createNetFetch(fakeNet({ status: 403, chunks: ['{}'] }))({}, 'https://avenue.cllmcmaster.ca/d2l/api/lp/1.63/users/whoami');
  assert.equal(response.url, 'https://avenue.cllmcmaster.ca/d2l/api/lp/1.63/users/whoami');
  assert.equal(response.redirected, false);
  assert.equal(response.status, 403);
});

test('method, headers and body are passed on, and an aborted signal stops the request', async () => {
  const net = fakeNet({ status: 204 });
  const response = await createNetFetch(net)({}, 'https://example.ca/', { method: 'POST', headers: { Accept: 'application/json' }, body: 'a=1' });
  assert.equal(response.status, 204);
  assert.equal(net.made[0].options.method, 'POST');
  assert.deepEqual(net.made[0].headers, { Accept: 'application/json' });
  assert.deepEqual(net.made[0].written, ['a=1']);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(createNetFetch(net)({}, 'https://example.ca/', { signal: controller.signal }), /abort/i);
});

test('a redirect loop is refused', async () => {
  const net = fakeNet({ redirects: Array.from({ length: 25 }, (_, i) => `https://example.ca/${i}`) });
  await assert.rejects(createNetFetch(net)({}, 'https://example.ca/'), /Too many redirects/);
  assert.equal(net.made[0].aborted, true);
});

test('repeated headers are kept', () => {
  assert.equal(toHeaders({ 'set-cookie': ['a=1', 'b=2'] }).get('set-cookie'), 'a=1, b=2');
});

// A response whose chunks the test pushes by hand, to check cancel, abort and pausing.
function manualNet() {
  const state = { aborted: false, paused: 0 };
  const net = {
    request() {
      const request = new EventEmitter();
      request.setHeader = () => {}; request.write = () => {}; request.followRedirect = () => {};
      request.abort = () => { state.aborted = true; };
      request.end = () => setImmediate(() => {
        const message = new EventEmitter();
        message.statusCode = 200; message.headers = {};
        message.pause = () => { state.paused += 1; }; message.resume = () => {};
        state.message = message;
        request.emit('response', message);
      });
      return request;
    },
  };
  return { net, state };
}

test('cancelling the body stops the download, and later chunks are ignored', async () => {
  const { net, state } = manualNet();
  const response = await createNetFetch(net)({}, 'https://example.ca/file');
  await response.body.cancel();
  assert.equal(state.aborted, true);
  assert.doesNotThrow(() => { state.message.emit('data', Buffer.from('late')); state.message.emit('end'); });
});

test('an abort after the headers fails the body read', async () => {
  const { net, state } = manualNet();
  const controller = new AbortController();
  const response = await createNetFetch(net)({}, 'https://example.ca/file', { signal: controller.signal });
  const reading = response.text();
  controller.abort();
  await assert.rejects(reading, /abort/i);
  assert.equal(state.aborted, true);
});

test('a reader that falls behind pauses the download', async () => {
  const { net, state } = manualNet();
  await createNetFetch(net)({}, 'https://example.ca/file');
  for (let i = 0; i < 40; i += 1) state.message.emit('data', Buffer.from('x'));
  assert.ok(state.paused > 0);
});
