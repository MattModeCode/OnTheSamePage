'use strict';

// fetch() through a partition's cookies that reports where the request ended up. Electron's session.fetch
// leaves response.url empty and redirected false after redirects, so a signed-in probe could not prove it was
// on the API and a sign-in bounce could not be seen by address. net.request reports every hop.

const MAX_REDIRECTS = 20;
const NO_BODY = new Set([204, 205, 304]);

function toHeaders(raw) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw || {})) {
    for (const item of [].concat(value)) headers.append(name, String(item));
  }
  return headers;
}

function abortError(signal) {
  return signal?.reason instanceof Error ? signal.reason : new DOMException('The request was aborted.', 'AbortError');
}

// The body as a web stream with backpressure: the message pauses while the reader is behind. Cancelling the
// stream (a failed write, an abort) stops the download, and no event after that can touch the stream again.
function bodyStream(message, stop) {
  let settled = false;
  let controller;
  const finish = (error) => {
    if (settled) return;
    settled = true;
    if (error) controller.error(error); else controller.close();
  };
  const stream = new ReadableStream({
    start(streamController) {
      controller = streamController;
      message.on('data', (chunk) => {
        if (settled) return;
        controller.enqueue(new Uint8Array(chunk));
        if (controller.desiredSize <= 0) message.pause?.();
      });
      message.on('end', () => finish());
      message.on('error', (error) => finish(error));
      message.on('aborted', () => finish(new Error('The response was cut off.')));
    },
    pull() { message.resume?.(); },
    cancel() { settled = true; stop(); },
  }, { highWaterMark: 16 });
  return { stream, fail: (error) => { finish(error); stop(); } };
}

// Returns fetch(partitionSession, url, init) → Response with url and redirected set. init.signal aborts the
// request, and the body too while it is still being read.
function createNetFetch(net) {
  return function netFetch(session, url, init = {}) {
    const { method = 'GET', headers = {}, body, signal } = init;
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(abortError(signal)); return; }
      let finalUrl = String(url);
      let hops = 0;
      let failBody = null;
      let ended = false;
      const request = net.request({ url: finalUrl, method, session, redirect: 'manual', useSessionCookies: true });
      const stop = () => { if (!ended) { ended = true; try { request.abort(); } catch { /* already finished */ } } };
      const cleanup = () => signal?.removeEventListener('abort', onAbort);
      function onAbort() {
        cleanup();
        if (failBody) failBody(abortError(signal)); else { stop(); reject(abortError(signal)); }
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      const fail = (error) => { cleanup(); stop(); reject(error); };
      const entries = headers instanceof Headers ? Object.fromEntries(headers) : headers;
      for (const [name, value] of Object.entries(entries)) request.setHeader(name, value);
      request.on('redirect', (_status, _method, redirectUrl) => {
        hops += 1;
        if (hops > MAX_REDIRECTS) { fail(new TypeError('Too many redirects.')); return; }
        finalUrl = redirectUrl;
        request.followRedirect();
      });
      request.on('response', (message) => {
        try {
          const status = message.statusCode;
          let responseBody = null;
          if (!NO_BODY.has(status)) {
            const piped = bodyStream(message, stop);
            responseBody = piped.stream;
            failBody = piped.fail;
          }
          message.on('end', () => { ended = true; cleanup(); });
          message.on('error', cleanup);
          const response = new Response(responseBody, {
            status, statusText: message.statusMessage || '', headers: toHeaders(message.headers),
          });
          Object.defineProperty(response, 'url', { value: finalUrl });
          Object.defineProperty(response, 'redirected', { value: hops > 0 });
          if (!responseBody) { ended = true; cleanup(); }
          resolve(response);
        } catch (error) {
          fail(error);
        }
      });
      request.on('error', (error) => { if (failBody) failBody(error); else fail(error); });
      if (body != null) request.write(typeof body === 'string' || Buffer.isBuffer(body) ? body : Buffer.from(body));
      request.end();
    });
  };
}

module.exports = { createNetFetch, toHeaders };
