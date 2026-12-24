'use strict';

const { isDaytime } = require('../session/session-manager.cjs');

// Why the 15-minute deadlines pass should stand down quietly instead of failing: the account is blocked
// (it needs the person) or it is outside the daytime when automatic sign-in is not allowed. Else null.
function skipReason(status, at = Date.now()) {
  if (status.state === 'blocked') return { key: `blocked:${status.detail}`, message: `Brightspace deadline check paused: ${status.detail}` };
  if (status.state === 'signed-out' && !isDaytime(at)) return { key: 'quiet', message: 'Brightspace deadline check paused until morning (quiet hours).' };
  return null;
}

// Logs a skip once per change of reason, not on every pass. resume() re-arms it after a pass that ran.
function createSkipNotes(log) {
  let last = '';
  return {
    skip({ key, message }) {
      if (key === last) return false;
      last = key;
      log(message);
      return true;
    },
    resume() { last = ''; },
  };
}

module.exports = { skipReason, createSkipNotes };
