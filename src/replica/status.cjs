'use strict';

// GET /status: per source, the freshest health across this computer and its linked peers. The computer
// with the newest lastOkAt wins and is named in syncedBy; with no success anywhere, the newest attempt wins.
// Ties go to this computer, which comes first in the list.
//
// Every contract source is always present. `state` is one of:
//   disabled  switched off on every computer that reports it
//   running   a sync of it is in progress on some computer, started within that job's time limit
//   error     the winning computer's last attempt failed (lastError is set)
//   standby   this computer is standing by for it: deadline mode "standby" skipped its last turn because
//             a linked computer synced it recently. Local only; a peer's standby never reaches this file.
//   never     no computer has a success recorded
//   idle      the last sync succeeded and nothing is running
// Precedence, first match wins: disabled > running > error > standby > never > idle.

const SOURCES = Object.freeze(['avenue', 'echo', 'childsmath', 'loncapa']);
const STATES = Object.freeze(['idle', 'running', 'error', 'disabled', 'standby', 'never']);

// A run counts as in progress only within its job's time limit from the attempt that started it, so a
// computer that went to sleep mid-sync cannot hold 'running' for ever.
const RUN_LIMIT_MINUTES = Object.freeze({ avenue: 6 * 60, echo: 72 * 60, childsmath: 30, loncapa: 30 });

const time = (iso) => (iso ? Date.parse(iso) || 0 : 0);

const isLive = (entry, limitMs, nowMs) => entry.running === true && nowMs - time(entry.lastAttemptAt) <= limitMs;

function stateOf(best, candidates, limitMs, nowMs, isStandingBy) {
  const enabled = candidates.filter(({ entry }) => entry.enabled !== false);
  if (enabled.length === 0) return 'disabled';
  if (enabled.some(({ entry }) => isLive(entry, limitMs, nowMs))) return 'running';
  if (best.entry.lastError) return 'error';
  if (isStandingBy) return 'standby';
  return best.entry.lastOkAt ? 'idle' : 'never';
}

function pickBest(candidates) {
  return candidates.reduce((top, next) => {
    const gap = time(next.entry.lastOkAt) - time(top.entry.lastOkAt);
    if (gap !== 0) return gap > 0 ? next : top;
    return time(next.entry.lastAttemptAt) > time(top.entry.lastAttemptAt) ? next : top;
  });
}

const EMPTY = Object.freeze({ lastOkAt: null, lastAttemptAt: null, lastError: '', auth: 'disabled', enabled: false, running: false });

function sourceStatus(site, holders, nowMs) {
  const reported = holders.filter((holder) => holder.health[site]).map((holder) => ({ name: holder.name, entry: holder.health[site] }));
  const candidates = reported.length ? reported : [{ name: null, entry: EMPTY }];
  const enabled = candidates.filter(({ entry }) => entry.enabled !== false);
  const best = pickBest(enabled.length ? enabled : candidates);
  // Only this computer's own report counts (it comes first), so a Mac on standby never makes the PC say so.
  const own = holders[0].health[site];
  const isStandingBy = own?.standby === true && own.enabled !== false;
  const newestAttempt = candidates.map(({ entry }) => entry.lastAttemptAt).filter(Boolean).sort().pop() ?? null;
  return {
    state: stateOf(best, candidates, RUN_LIMIT_MINUTES[site] * 60_000, nowMs, isStandingBy), lastOkAt: best.entry.lastOkAt ?? null, lastAttemptAt: newestAttempt,
    lastError: best.entry.lastError || '', auth: best.entry.auth || 'unknown', syncedBy: best.entry.lastOkAt ? best.name : null,
  };
}

function buildStatus({ device, localHealth = {}, peers = [], now = new Date() }) {
  const holders = [{ name: device.name, health: localHealth }, ...peers.map((peer) => ({ name: peer.name, health: peer.health || {} }))];
  const sources = Object.fromEntries(SOURCES.map((site) => [site, sourceStatus(site, holders, now.getTime())]));
  return { device: { id: device.id, name: device.name, platform: device.platform }, generatedAt: now.toISOString(), sources };
}

module.exports = { buildStatus, SOURCES, STATES };
