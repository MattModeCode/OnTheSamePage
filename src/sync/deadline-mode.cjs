'use strict';

// Whether a structured deadline job (Child's Math, LON-CAPA, the Brightspace deadline pass) runs on this turn.
//   on       always
//   off      never
//   standby  only when no linked computer reports a clean run of that source in the last 6 hours;
//            with no linked computers it behaves as "on"
// A linked computer's evidence is its own report of the source. The Brightspace deadline pass keeps out of
// Brightspace's health, so the Brightspace files sync is what stands in for it.

const STANDBY_WINDOW_MS = 6 * 60 * 60 * 1000;
// A peer stamp further ahead than this is a wrong clock, not evidence of a recent run.
const CLOCK_SLACK_MS = 5 * 60 * 1000;
const PEER_SOURCE = Object.freeze({ childsmath: 'childsmath', loncapa: 'loncapa', avenueDeadlines: 'avenue' });

const time = (iso) => (iso ? Date.parse(iso) || 0 : 0);

function peerSyncedRecently(peers, jobId, nowMs) {
  const source = PEER_SOURCE[jobId];
  return peers.some((peer) => {
    const entry = peer.health?.[source];
    return entry && entry.enabled !== false && Math.max(0, nowMs - time(entry.lastOkAt)) <= STANDBY_WINDOW_MS && time(entry.lastOkAt) <= nowMs + CLOCK_SLACK_MS;
  });
}

// 'run', 'standby' (skipped because a peer has it), 'off', or 'wait' (the link has not reported yet).
function decideDeadlineRun({ mode, jobId, peers = [], nowMs = Date.now(), isLinkSettling = false }) {
  if (!Object.hasOwn(PEER_SOURCE, jobId)) throw new Error(`${jobId} is not a deadline job.`);
  if (mode === 'off') return 'off';
  if (mode !== 'standby') return 'run';
  if (isLinkSettling) return 'wait';
  return peerSyncedRecently(peers, jobId, nowMs) ? 'standby' : 'run';
}

module.exports = { decideDeadlineRun, STANDBY_WINDOW_MS, PEER_SOURCE };
