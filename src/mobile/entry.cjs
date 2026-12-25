'use strict';

// What the iPhone app loads. Swift calls `core.call(name, argumentsJSON)` for an action and
// `core.run(name, argumentsJSON, done)` for one that waits on the network; both answer in JSON.
require('./shims.cjs');
const { createMobileCore } = require('./core.cjs');

const { native } = globalThis;

// Header names are looked up in lower case; Swift sends them that way.
const fetch = (url, { method, headers, body }) => new Promise((resolve, reject) => {
  native.fetch(url, method, JSON.stringify(headers), body ?? null, (failure, status, headersJson, text) => {
    if (failure) { reject(new Error(failure)); return; }
    const received = JSON.parse(headersJson);
    resolve({
      status, ok: status >= 200 && status < 300, headers: { get: (key) => received[key.toLowerCase()] ?? null },
      json: async () => JSON.parse(text), text: async () => text,
    });
  });
});

const core = createMobileCore({
  deviceId: native.deviceId(), load: native.load, save: native.save, token: native.token, saveToken: native.saveToken,
  fetch, setTimer: native.setTimer, clearTimer: native.clearTimer, randomId: native.randomId, log: native.log, changed: native.changed,
});

const answer = (value) => JSON.stringify({ value: value ?? null });
const refuse = (error) => JSON.stringify({ error: String(error?.message || 'Something went wrong.') });

globalThis.core = {
  call(name, args) { try { return answer(core[name](...JSON.parse(args))); } catch (error) { return refuse(error); } },
  run(name, args, done) { Promise.resolve().then(() => core[name](...JSON.parse(args))).then(() => done(answer()), (error) => done(refuse(error))); },
};
