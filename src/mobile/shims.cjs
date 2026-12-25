'use strict';

// JavaScriptCore has the language but none of the web or Node globals. These are the few the shared code uses,
// each no larger than that use; `native` is the object ios/OnTheSamePage/Core.swift puts on the global scope.
const { native } = globalThis;

globalThis.Buffer = {
  byteLength: (text) => native.byteLength(text),
  from: (text, from) => ({ toString: () => (from === 'base64' ? native.fromBase64(text) : native.toBase64(text)) }),
};

globalThis.URL = class URL {
  constructor(value) {
    const href = String(value);
    const match = /^([a-z][a-z0-9+.-]*:)\/\/[^\s/?#]+\S*$/i.exec(href);
    if (!match) throw new TypeError('Invalid URL');
    this.protocol = match[1].toLowerCase();
    this.href = href;
  }
};

// The time limit is the native request's own (Core.swift), so there is no signal to pass on.
globalThis.AbortSignal = { timeout: () => undefined };
