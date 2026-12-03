'use strict';

// Keeps this computer's board in step with the others through a remote (see remote-github.cjs).
// A cycle pulls every changed peer file into the board, then pushes this computer's replica if its
// content changed. A computer pulls before its first push, so an empty board never publishes first.
// Timers, clock and ids are injected, so tests drive the whole thing without waiting.
//
// Times from another computer are never trusted for anything that matters here: a request or a banner is
// fresh for five minutes from when this computer first saw it, and stamps further ahead than five minutes
// are pulled back (see clampStamps). A peer whose clock is off by more than that gets a link warning.

const crypto = require('node:crypto');
const { buildReplica, serializeReplica, replicaDigest, parseReplica, REQUEST_TYPES } = require('./replica-file.cjs');
const { clampStamps } = require('./merge.cjs');

const POLL_MS = 15000;
const FAST_POLL_MS = 3000;
const PUSH_DEBOUNCE_MS = 2000;
const MAX_BACKOFF_MS = 5 * 60 * 1000;
// A rate limit says when it resets; that is honoured up to an hour.
const MAX_RATE_BACKOFF_MS = 60 * 60 * 1000;
const REQUEST_TTL_MS = 5 * 60 * 1000;
const MAX_HANDLED_REQUESTS = 500;
const HANDLED_KEEP_MS = 60 * 60 * 1000;
// Sign-ins asked for by other computers: one per computer per site in this window, and this many an hour in all.
const PEER_SIGN_IN_GAP_MS = 5 * 60 * 1000;
const MAX_PEER_SIGN_INS_PER_HOUR = 6;
const HOUR_MS = 60 * 60 * 1000;
// A device id and a site id, with room to spare.
const MAX_SIGN_IN_KEY = 80;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
// A leaked token must not flood the board (and so the calendar): peer files read, and brand-new peer cards taken, per pull.
const MAX_PEER_FILES_PER_PULL = 8;
const MAX_NEW_CARDS_PER_PEER_PULL = 200;
const SITE_ID = /^[a-z][a-z0-9]{0,23}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// Fresh for five minutes from when this computer first saw it, whatever the sender's clock says.
const isFreshSince = (seenAtMs, nowMs) => typeof seenAtMs === 'number' && nowMs - seenAtMs <= REQUEST_TTL_MS;
// A peer's MFA banner, or null once it is too old to matter (the peer went quiet mid-approval).
const activeBanner = (peer, nowMs) => (peer?.banner && isFreshSince(peer.bannerSeenAt, nowMs) ? peer.banner : null);
const bannerKey = (peerId, banner) => (banner ? `${peerId}|${banner.site}|${banner.mfaNumber}|${banner.at}` : null);

// loadHandled/saveHandled keep the ids of requests already taken, as [{ id, at }], so a restart does not take one twice.
// loadSignIns/saveSignIns keep the sign-ins taken for other computers in the last hour, as [{ key, at }] with `at`
// in this computer's ms, so a restart does not reset the limits.
function createReplicator({
  board, notices = null, remote, deviceId, getInfo, getLocal = () => ({}), onApplied = () => {}, onNotices = () => {}, onRequest = () => {}, log = () => {},
  now = () => new Date(), setTimer = setTimeout, clearTimer = clearTimeout, randomId = () => crypto.randomUUID(),
  loadHandled = () => [], saveHandled = () => {}, loadSignIns = () => [], saveSignIns = () => {},
}) {
  let started = false;
  // Bumped by stop(): a cycle that began under an older generation makes no further changes.
  let generation = 0;
  let fast = false;
  let failures = 0;
  let pulledOnce = false;
  let lastDigest = null;
  let pollHandle = null;
  let pollMs = null;
  let pushHandle = null;
  let chain = Promise.resolve();
  let status = { state: 'off', lastPushAt: null, lastPullAt: null, lastError: '' };
  let peerMap = new Map();
  let myRequests = [];
  // Device files listed by the last completed pull. A request is only taken from a computer already known.
  let knownDevices = new Set();
  // When this computer first saw each peer request (by id) and banner (by peer and content), in its own ms.
  let requestSeen = new Map();
  let bannerSeen = new Map();
  // Sign-ins taken for other computers in the last hour: which computer and site, and when.
  let recentSignIns = readSignIns();
  const seenShas = new Map();
  // Peer files with new cards held back by the cap: read again next pull even if unchanged.
  let unfinished = new Set();
  const listeners = new Set();
  let handled = readHandled();

  const isLive = (gen) => started && gen === generation;

  // A time ahead of this clock (it was set back) counts as now, so it holds for an hour at most.
  function readSignIns() {
    let saved;
    try { saved = loadSignIns(); } catch (error) { log(`Link: could not read the recent sign-ins (${error.message}).`); saved = []; }
    if (!Array.isArray(saved)) return [];
    const nowMs = now().getTime();
    return saved
      .filter((entry) => typeof entry?.key === 'string' && entry.key.length <= MAX_SIGN_IN_KEY && Number.isFinite(entry.at))
      .map((entry) => ({ key: entry.key, at: Math.min(entry.at, nowMs) }))
      .filter((entry) => nowMs - entry.at < HOUR_MS)
      .slice(-MAX_PEER_SIGN_INS_PER_HOUR);
  }

  function readHandled() {
    let saved;
    try { saved = loadHandled(); } catch (error) { log(`Link: could not read the handled requests (${error.message}).`); saved = []; }
    if (!Array.isArray(saved)) return new Map();
    return new Map(saved.filter((entry) => typeof entry?.id === 'string' && typeof entry.at === 'string').slice(-MAX_HANDLED_REQUESTS).map((entry) => [entry.id, entry.at]));
  }

  // Remembered before acting: a sign-in taken at most once beats one taken twice after a crash.
  function markHandled(id) {
    const cutoff = now().getTime() - HANDLED_KEEP_MS;
    const kept = [...handled].filter(([, at]) => Date.parse(at) >= cutoff).slice(-(MAX_HANDLED_REQUESTS - 1));
    handled = new Map([...kept, [id, now().toISOString()]]);
    try { saveHandled([...handled].map(([key, at]) => ({ id: key, at }))); }
    catch (error) { log(`Link: could not save the handled requests (${error.message}).`); }
  }

  const emit = () => { for (const listener of listeners) { try { listener(); } catch (error) { log(`Link listener failed: ${error.message}`); } } };
  const setStatus = (patch) => { status = { ...status, ...patch }; };
  const enqueue = (operation) => { const run = chain.then(operation); chain = run.catch(() => {}); return run; };

  // Applies a peer's cards. If one card is rejected by the board's own checks the rest still go in.
  // Returns the changed card ids and any calendar events a settled key clash left behind.
  function applyCards(cards) {
    let result;
    try {
      result = board.applyReplica(cards);
    } catch {
      result = cards.reduce((sum, card) => {
        try {
          const one = board.applyReplica([card]);
          return { changedIds: [...sum.changedIds, ...one.changedIds], skippedIds: [...sum.skippedIds, ...one.skippedIds] };
        } catch (error) {
          log(`Link: skipped a card that could not be stored (${error.message}).`);
          return sum;
        }
      }, { changedIds: [], skippedIds: [] });
    }
    const changedIds = [...result.changedIds];
    const orphanedEventIds = [];
    for (const id of result.skippedIds) {
      try {
        const outcome = board.resolveKeyClash(cards.find((card) => card.id === id));
        if (outcome.changed) changedIds.push(outcome.winnerId);
        if (outcome.orphanedEventId) orphanedEventIds.push(outcome.orphanedEventId);
      } catch (error) {
        log(`Link: could not settle two cards for one deadline (${error.message}).`);
      }
    }
    return { changedIds, orphanedEventIds };
  }

  // Updates to cards this computer has go in whole; only the first MAX_NEW_CARDS_PER_PEER_PULL new ones do.
  // Cards are sorted by id in the file, so the next pull carries on from the same place.
  function limitNewCards(cards) {
    let fresh = 0;
    const taken = cards.filter((card) => {
      if (board.get(card.id)) return true;
      fresh += 1;
      return fresh <= MAX_NEW_CARDS_PER_PEER_PULL;
    });
    return { taken, deferred: cards.length - taken.length };
  }

  // Notices and read hashes from a peer. A failure here never blocks the cards.
  function applyNotices(replica) {
    if (!notices) return;
    try {
      const { changedIds } = notices.applyReplica(replica.notices);
      notices.addHashes(replica.readHashes);
      if (changedIds.length) onNotices(changedIds);
    } catch (error) { log(`Link: could not store a peer's notices (${error.message}).`); }
  }

  // A sign-in must name this computer; a sync-now may go to every computer.
  const forMe = (request) => (request.target ? request.target === deviceId : request.type !== 'sign-in');

  // A sign-in for another computer goes ahead at most once per computer and site in five minutes, and
  // a few times an hour in all, so a leaked token cannot turn into a stream of phone prompts.
  // Saved before the request is acted on, like the handled ids.
  function allowSignIn(peerId, site, nowMs) {
    const key = `${peerId}|${site}`;
    const recent = recentSignIns.filter((entry) => nowMs - entry.at < HOUR_MS);
    const tooSoon = recent.some((entry) => entry.key === key && nowMs - entry.at < PEER_SIGN_IN_GAP_MS);
    if (tooSoon || recent.length >= MAX_PEER_SIGN_INS_PER_HOUR) { recentSignIns = recent; return false; }
    recentSignIns = [...recent, { key, at: nowMs }];
    try { saveSignIns(recentSignIns); }
    catch (error) { log(`Link: could not save the recent sign-ins (${error.message}).`); }
    return true;
  }

  // Skipped requests are counted and logged once per file read, so a flood of them is one line, not many.
  function takeRequests(replica, known) {
    const nowMs = now().getTime();
    const name = replica.name || 'A new computer';
    let waiting = 0;
    let tooSoon = 0;
    for (const request of replica.requests) {
      if (handled.has(request.id) || !forMe(request) || !isFreshSince(requestSeen.get(request.id), nowMs)) continue;
      // A computer seen for the first time is not trusted with requests yet. The request is not marked
      // handled, so its next push can still deliver it while it is fresh.
      if (!known) { waiting += 1; continue; }
      markHandled(request.id);
      if (request.type === 'sign-in' && !allowSignIn(replica.deviceId, request.site, nowMs)) { tooSoon += 1; continue; }
      try { onRequest({ ...request, from: { id: replica.deviceId, name: replica.name } }); }
      catch (error) { log(`Link: a request from ${name} failed (${error.message}).`); }
    }
    if (waiting) log(`Link: ${name} sent ${waiting} request(s) before this computer knew it; they wait for its next update.`);
    if (tooSoon) log(`Link: skipped ${tooSoon} sign-in request(s) from ${name}: asked again too soon.`);
  }

  // Notices carry stamps too; a future stamp is pulled back as it is for cards (the board does that for cards).
  function clampNotices(notices, nowMs) {
    return notices.map((notice) => (isRecord(notice) && isRecord(notice.stamps)
      ? { ...notice, stamps: clampStamps(notice.stamps, nowMs + MAX_CLOCK_SKEW_MS) } : notice));
  }

  // The peer entry for a replica just read. `fresh` is true when the file changed while this computer was
  // watching, so its write time is a reading of the peer's clock rather than of how long it was away.
  function peerEntry(replica, previous, fresh, nowMs) {
    const key = bannerKey(replica.deviceId, replica.banner);
    if (key && !bannerSeen.has(key)) bannerSeen = new Map(bannerSeen).set(key, nowMs);
    const skew = fresh ? Date.parse(replica.writtenAt) - nowMs : null;
    return {
      deviceId: replica.deviceId, name: replica.name, platform: replica.platform, writtenAt: replica.writtenAt,
      health: replica.health, banner: replica.banner, bannerSeenAt: key ? bannerSeen.get(key) : null, requests: replica.requests,
      clockSkewMs: skew === null ? previous?.clockSkewMs ?? null : skew,
    };
  }

  function rememberSeen(replica, nowMs) {
    const fresh = replica.requests.filter((request) => !requestSeen.has(request.id)).map((request) => [request.id, nowMs]);
    if (fresh.length) requestSeen = new Map([...requestSeen, ...fresh]);
  }

  // Only what a peer still carries is remembered, so the maps stay small and a request never looks new twice.
  function pruneSeen() {
    const peers = [...peerMap.values()];
    const requestIds = new Set(peers.flatMap((peer) => peer.requests.map((request) => request.id)));
    const banners = new Set(peers.map((peer) => bannerKey(peer.deviceId, peer.banner)).filter(Boolean));
    requestSeen = new Map([...requestSeen].filter(([id]) => requestIds.has(id)));
    bannerSeen = new Map([...bannerSeen].filter(([key]) => banners.has(key)));
  }

  const withoutId = (ids, id) => new Set([...ids].filter((entry) => entry !== id));

  // Computers already seen come first, so files a stranger keeps changing cannot crowd out the real peer;
  // the rest take turns from a start point that moves each pull.
  let rotation = 0;
  function orderPeers(peers) {
    const known = peers.filter((file) => peerMap.has(file.id));
    const others = peers.filter((file) => !peerMap.has(file.id));
    const start = others.length ? rotation % others.length : 0;
    rotation += 1;
    return [...known, ...others.slice(start), ...others.slice(0, start)];
  }

  async function pull(gen) {
    const { files } = await remote.listDevices();
    if (!isLive(gen)) return;
    const present = new Set(files.map((file) => file.id));
    const changed = files.filter((file) => (file.id !== deviceId || !pulledOnce) && (seenShas.get(file.id) !== file.sha || unfinished.has(file.id)));
    const peers = orderPeers(changed.filter((file) => file.id !== deviceId));
    const wanted = [...changed.filter((file) => file.id === deviceId), ...peers.slice(0, MAX_PEER_FILES_PER_PULL)];
    if (peers.length > MAX_PEER_FILES_PER_PULL) log(`Link: ${peers.length} computers have changed files; read ${MAX_PEER_FILES_PER_PULL} this time.`);
    let nextUnfinished = new Set([...unfinished].filter((id) => present.has(id)));
    let deferredTotal = 0;
    const changedIds = [];
    const orphanedEventIds = [];
    let nextPeers = new Map([...peerMap].filter(([id]) => present.has(id)));
    for (const file of wanted) {
      const read = await remote.readDevice(file.id);
      if (!isLive(gen)) return;
      if (!read) continue;
      let replica;
      try { replica = parseReplica(read.text); } catch (error) {
        log(`Link: ignored an unreadable replica (${error.message}).`);
        seenShas.set(file.id, file.sha);
        nextUnfinished = withoutId(nextUnfinished, file.id);
        continue;
      }
      if (replica.deviceId !== file.id) { seenShas.set(file.id, file.sha); nextUnfinished = withoutId(nextUnfinished, file.id); continue; }
      const nowMs = now().getTime();
      const { taken, deferred } = file.id === deviceId ? { taken: replica.cards, deferred: 0 } : limitNewCards(replica.cards);
      nextUnfinished = deferred ? new Set(nextUnfinished).add(file.id) : new Set([...nextUnfinished].filter((id) => id !== file.id));
      deferredTotal += deferred;
      const applied = applyCards(taken);
      changedIds.push(...applied.changedIds);
      orphanedEventIds.push(...applied.orphanedEventIds);
      applyNotices({ ...replica, notices: clampNotices(replica.notices, nowMs) });
      const changedWhileWatched = seenShas.has(file.id);
      seenShas.set(file.id, file.sha);
      if (file.id === deviceId) continue;
      const clean = { ...replica, notices: clampNotices(replica.notices, nowMs) };
      rememberSeen(clean, nowMs);
      nextPeers = new Map(nextPeers).set(file.id, peerEntry(clean, peerMap.get(file.id), changedWhileWatched, nowMs));
      takeRequests(clean, knownDevices.has(file.id));
    }
    if (deferredTotal) log(`Link: held back ${deferredTotal} new card(s) from other computers; they arrive on later syncs.`);
    unfinished = nextUnfinished;
    peerMap = nextPeers;
    knownDevices = present;
    pruneSeen();
    pulledOnce = true;
    setStatus({ lastPullAt: now().toISOString() });
    if (changedIds.length || orphanedEventIds.length) onApplied([...new Set(changedIds)], { orphanedEventIds });
  }

  function snapshot() {
    const nowMs = now().getTime();
    myRequests = myRequests.filter((request) => nowMs - Date.parse(request.at) <= REQUEST_TTL_MS);
    const local = getLocal() || {};
    return buildReplica({
      deviceId, ...getInfo(), now: now(), cards: board.list(), notices: notices?.list() ?? [], readHashes: notices?.readHashes() ?? [], health: local.health, banner: local.banner, requests: myRequests,
    });
  }

  async function push(gen) {
    if (!pulledOnce || !isLive(gen)) return;
    const replica = snapshot();
    const digest = replicaDigest(replica);
    if (digest === lastDigest) return;
    await remote.writeDevice(deviceId, serializeReplica(replica));
    lastDigest = digest;
    setStatus({ lastPushAt: now().toISOString() });
  }

  const pullThenPush = async (gen) => { await pull(gen); await push(gen); };

  function failureDelay(error) {
    failures += 1;
    if (error?.name === 'RemoteAuthError') return MAX_BACKOFF_MS;
    const growing = Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** failures);
    return Math.min(MAX_RATE_BACKOFF_MS, Math.max(growing, error?.backoffMs || 0));
  }

  // Fast while a sign-in waits on a phone here or on a peer, or while this computer's own sign-in request is out.
  function wantFast() {
    if (fast) return true;
    const nowMs = now().getTime();
    let local;
    try { local = getLocal() || {}; } catch { local = {}; }
    if (local.banner) return true;
    if (myRequests.some((request) => request.type === 'sign-in' && nowMs - Date.parse(request.at) <= REQUEST_TTL_MS)) return true;
    return [...peerMap.values()].some((peer) => activeBanner(peer, nowMs));
  }

  function schedulePoll(delay) {
    if (pollHandle) clearTimer(pollHandle);
    pollHandle = null;
    if (!started) return;
    pollMs = delay ?? (wantFast() ? FAST_POLL_MS : POLL_MS);
    pollHandle = setTimer(() => { pollHandle = null; void enqueue(() => cycle()); }, pollMs);
  }

  // A banner came or went: move the next poll to the matching pace. A failing link keeps its backoff.
  function refreshPoll() {
    if (!started || !pollHandle || failures > 0) return;
    if (pollMs !== (wantFast() ? FAST_POLL_MS : POLL_MS)) schedulePoll();
  }

  // Never rejects: a failure becomes status and a longer wait. A cycle that outlives stop() changes nothing.
  async function cycle(operation = pullThenPush) {
    const gen = generation;
    if (!isLive(gen)) return;
    let delay;
    try {
      await operation(gen);
      if (!isLive(gen)) return;
      failures = 0;
      setStatus({ state: 'ok', lastError: '' });
    } catch (error) {
      if (!isLive(gen)) return;
      delay = failureDelay(error);
      setStatus({ state: error?.name === 'RemoteAuthError' ? 'auth' : 'error', lastError: String(error?.message || 'Sync failed.').slice(0, 200) });
    }
    schedulePoll(delay);
    emit();
  }

  return {
    start() {
      if (started) return chain;
      started = true;
      return enqueue(() => cycle());
    },
    // Resolves once a cycle in flight has finished; nothing it does after stop() reaches the board or the remote.
    stop() {
      started = false;
      generation += 1;
      if (pollHandle) clearTimer(pollHandle);
      if (pushHandle) clearTimer(pushHandle);
      pollHandle = null;
      pushHandle = null;
      setStatus({ state: 'off' });
      emit();
      return chain;
    },
    // Pushes a change still waiting on its debounce, when the link is working. For quitting.
    flush() {
      if (!started || !pulledOnce || status.state !== 'ok') return Promise.resolve();
      if (pushHandle) clearTimer(pushHandle);
      pushHandle = null;
      return enqueue(() => cycle(push));
    },
    // Something local changed. Changes within the debounce window go out as one push; a failing link waits for its backoff.
    notifyChange() {
      refreshPoll();
      if (!started || pushHandle) return;
      pushHandle = setTimer(() => {
        pushHandle = null;
        if (failures > 0) return;
        void enqueue(() => cycle(pulledOnce ? push : undefined));
      }, PUSH_DEBOUNCE_MS);
    },
    // Ask another computer to sign in to a site or sync it now. Each request is handled once per computer;
    // a sign-in must name its computer, so one press never sends a phone prompt from every computer.
    // A sign-in asked for while the link is backing off is pushed straight away: a person is waiting on it.
    request(type, site, target = null) {
      if (!REQUEST_TYPES.includes(type)) throw new RangeError('Unknown request.');
      if (!SITE_ID.test(String(site))) throw new RangeError('Unknown site.');
      if (target !== null && !UUID.test(String(target))) throw new RangeError('Unknown computer.');
      if (type === 'sign-in' && !target) throw new RangeError('A sign-in request needs a computer.');
      const id = randomId();
      myRequests = [...myRequests, { id, type, site, at: now().toISOString(), target }];
      this.notifyChange();
      if (type === 'sign-in' && started && failures > 0) void enqueue(() => cycle(pulledOnce ? push : undefined));
      return id;
    },
    requestSync(site, target = null) { return this.request('sync-now', site, target); },
    setFastPoll(on) {
      fast = Boolean(on);
      refreshPoll();
    },
    syncNow: () => (started ? enqueue(() => cycle()) : Promise.resolve()),
    peers: () => [...peerMap.values()],
    status: () => ({ ...status }),
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

module.exports = {
  createReplicator, activeBanner, REQUEST_TTL_MS, POLL_MS, FAST_POLL_MS, PUSH_DEBOUNCE_MS, MAX_BACKOFF_MS, MAX_RATE_BACKOFF_MS,
  PEER_SIGN_IN_GAP_MS, MAX_PEER_SIGN_INS_PER_HOUR, MAX_CLOCK_SKEW_MS, MAX_PEER_FILES_PER_PULL, MAX_NEW_CARDS_PER_PEER_PULL,
};
