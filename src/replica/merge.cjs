'use strict';

// Field-level merge for replicating a board between computers. Pure: nothing here touches the
// database, the clock or the network, and no input is ever mutated.
//
// Fields travel in groups, and a group is stamped and merged as a unit so related fields never tear
// (a card cannot end up "done" with someone else's doneAt). Each group carries one stamp:
//   { at: ISO string, by: deviceId, origin: 'user' | 'source' | 'system' }
//
// Which side's group wins is a lexicographic comparison, highest first:
//   1. tier        (status group of a card only, see below; every other group is one tier)
//   2. at          the later stamp
//   3. origin rank user 2, system 1, source 0. Only a tie-breaker: it never beats a later time.
//   4. by          the larger device id, so two devices stamping the same instant still agree
//   5. status rank archived > done > todo (notices: dismissed > read > unread)
//   6. the group's JSON, larger wins
// A missing (or malformed) stamp is tier -1, so it loses to any stamp. Because the winner is the
// maximum of a total order, merging is commutative, associative and idempotent, so replicas converge
// whatever order they exchange state in.
//
// The status-group tier encodes the one rule that is not about time: a 'source' stamp can never
// overwrite a 'user' stamp on the status group unless the source stamp is newer AND says
// status 'done' with doneBy 'auto'. A source stamp that says anything else is tier 0, below every
// user or system stamp and below every auto check-off, so:
//   - a card the user finished is never reopened by a source update, however recent;
//   - a card the user reopened stays open against an older auto check-off, and is finished again
//     only by an auto check-off stamped after the reopen (the source reports completion after it);
//   - two source stamps still order by time, except that a source "todo" never undoes a source
//     auto check-off, which is the same "never reopened by a source" rule.
// A pairwise rule ("beats the user only if newer and done") is not associative; putting the rule in
// the tier keeps the order total, which is what makes the merge converge.

const CARD_GROUPS = Object.freeze({
  status: Object.freeze(['status', 'doneBy', 'doneAt']),
  due: Object.freeze(['dueAt', 'sourceDueAt', 'duePinned']),
  content: Object.freeze(['course', 'title', 'kind', 'url', 'source', 'sourceKey']),
  progress: Object.freeze(['progressDone', 'progressTotal', 'submittedAt']),
  subtasks: Object.freeze(['subtasks']),
  edits: Object.freeze(['edits']),
});
const NOTICE_GROUPS = Object.freeze({
  status: Object.freeze(['status']),
  content: Object.freeze(['course', 'title', 'summary', 'readFull', 'postedAt', 'url']),
});
const GROUPS = CARD_GROUPS;

const ORIGIN_RANK = Object.freeze({ user: 2, system: 1, source: 0 });
const STATUS_RANK = Object.freeze({ archived: 2, done: 1, todo: 0, dismissed: 2, read: 1, unread: 0 });
const NO_STAMP_TIER = -1;
const SOURCE_TIER = 0;
const NORMAL_TIER = 1;

const CARD = Object.freeze({ kind: 'card', groups: CARD_GROUPS });
const NOTICE = Object.freeze({ kind: 'notice', groups: NOTICE_GROUPS });
const KNOWN_GROUPS = Object.freeze([...new Set([...Object.keys(CARD_GROUPS), ...Object.keys(NOTICE_GROUPS)])]);

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function assertEntity(value, name) {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) throw new TypeError(`${name} must be an object with a text id.`);
}

// Stamps are re-written with `at` in canonical ISO form so equal instants compare equal as text too.
function cleanStamp(stamp) {
  if (!isRecord(stamp) || typeof stamp.at !== 'string' || typeof stamp.by !== 'string' || !stamp.by) return null;
  if (!has(ORIGIN_RANK, stamp.origin)) return null;
  const time = Date.parse(stamp.at);
  if (Number.isNaN(time)) return null;
  return { at: new Date(time).toISOString(), by: stamp.by, origin: stamp.origin };
}

function cleanStamps(stamps, groups) {
  const clean = {};
  if (!isRecord(stamps)) return clean;
  for (const group of Object.keys(groups)) {
    const stamp = cleanStamp(stamps[group]);
    if (stamp) clean[group] = stamp;
  }
  return clean;
}

function groupValue(entity, fields) {
  // Legacy replicas have neither of these optional fields. Preserve their shape on round trips.
  if ((fields === CARD_GROUPS.subtasks || fields === CARD_GROUPS.edits) && !has(entity, fields[0])) return {};
  return Object.fromEntries(fields.map((field) => [field, entity[field] ?? null]));
}
const groupJson = (value, fields) => JSON.stringify(fields.map((field) => value[field]));
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function tierOf(def, group, value, stamp) {
  if (!stamp) return NO_STAMP_TIER;
  if (def.kind === 'card' && group === 'status' && stamp.origin === 'source') {
    return value.status === 'done' && value.doneBy === 'auto' ? NORMAL_TIER : SOURCE_TIER;
  }
  return NORMAL_TIER;
}

function sideOf(def, group, entity, stamps) {
  const fields = def.groups[group];
  const value = groupValue(entity, fields);
  const stamp = stamps[group] || null;
  return { value, stamp, tier: tierOf(def, group, value, stamp), json: groupJson(value, fields) };
}

// Positive when side `a` outranks side `b`; zero only when they are the same group state.
function compareSides(a, b) {
  return (a.tier - b.tier)
    || ((a.stamp ? Date.parse(a.stamp.at) : 0) - (b.stamp ? Date.parse(b.stamp.at) : 0))
    || ((a.stamp ? ORIGIN_RANK[a.stamp.origin] : 0) - (b.stamp ? ORIGIN_RANK[b.stamp.origin] : 0))
    || compareText(a.stamp?.by ?? '', b.stamp?.by ?? '')
    || ((STATUS_RANK[a.value.status] ?? 0) - (STATUS_RANK[b.value.status] ?? 0))
    || compareText(a.json, b.json);
}

const earliest = (a, b) => (!a ? b ?? null : !b ? a : a <= b ? a : b);
const latest = (a, b) => (!a ? b ?? null : !b ? a : a >= b ? a : b);

function mergeEntity(def, local, remote) {
  assertEntity(local, 'local');
  assertEntity(remote, 'remote');
  if (local.id !== remote.id) throw new RangeError(`Cannot merge different ids (${local.id}, ${remote.id}).`);
  const localStamps = cleanStamps(local.stamps, def.groups);
  const remoteStamps = cleanStamps(remote.stamps, def.groups);
  const merged = { id: local.id };
  const stamps = {};
  for (const group of Object.keys(def.groups)) {
    const mine = sideOf(def, group, local, localStamps);
    const theirs = sideOf(def, group, remote, remoteStamps);
    const winner = compareSides(mine, theirs) >= 0 ? mine : theirs;
    Object.assign(merged, winner.value);
    if (winner.stamp) stamps[group] = { ...winner.stamp };
  }
  // Notices have no timestamps of their own; only cards carry createdAt and updatedAt.
  if (def.kind === 'card') {
    merged.createdAt = earliest(local.createdAt ?? null, remote.createdAt ?? null);
    merged.updatedAt = latest(local.updatedAt ?? null, remote.updatedAt ?? null);
  }
  merged.stamps = stamps;
  return merged;
}

// A card with only replicated fields: the shape that is safe to send to another computer.
function replicaOf(def, entity) {
  assertEntity(entity, 'entity');
  const out = { id: entity.id };
  for (const fields of Object.values(def.groups)) Object.assign(out, groupValue(entity, fields));
  if (def.kind === 'card') {
    out.createdAt = entity.createdAt ?? null;
    out.updatedAt = entity.updatedAt ?? null;
  }
  out.stamps = cleanStamps(entity.stamps, def.groups);
  return out;
}

// Same card with local-only fields removed. Only the replicated fields are kept, so a new local-only
// field can never leak by being added to the card.
const toReplica = (card) => replicaOf(CARD, card);
const toNoticeReplica = (notice) => replicaOf(NOTICE, notice);

// `calendarEventId` belongs to this computer's Calendar: the local value is kept, the remote one ignored.
function mergeCard(local, remote) {
  const merged = mergeEntity(CARD, local, remote);
  return local.calendarEventId === undefined ? merged : { ...merged, calendarEventId: local.calendarEventId };
}

const mergeNotice = (local, remote) => mergeEntity(NOTICE, local, remote);

const withoutUpdatedAt = (entity) => JSON.stringify({ ...entity, updatedAt: undefined });

function mergeList(def, merge, normalise, localList, remoteList) {
  if (!Array.isArray(localList) || !Array.isArray(remoteList)) throw new TypeError('Both sides must be arrays.');
  const byId = new Map();
  for (const entity of localList) {
    assertEntity(entity, 'local item');
    byId.set(entity.id, entity);
  }
  const incoming = new Map();
  for (const entity of remoteList) {
    assertEntity(entity, 'remote item');
    const earlier = incoming.get(entity.id);
    incoming.set(entity.id, earlier ? merge(earlier, entity) : entity);
  }
  const changedIds = [];
  const merged = new Map(byId);
  for (const [id, remote] of incoming) {
    const local = byId.get(id);
    const next = local ? merge(local, remote) : normalise(remote);
    merged.set(id, next);
    if (!local || withoutUpdatedAt(normalise(local)) !== withoutUpdatedAt(normalise(next))) changedIds.push(id);
  }
  return { cards: [...merged.values()], changedIds };
}

function mergeCards(localList, remoteList) {
  return mergeList(CARD, mergeCard, toReplica, localList, remoteList);
}

function mergeNotices(localList, remoteList) {
  const { cards, changedIds } = mergeList(NOTICE, mergeNotice, toNoticeReplica, localList, remoteList);
  return { notices: cards, changedIds };
}

// Returns a copy of `entity` with the stamp for `group` set. Writers call this when they change a group.
function stamp(entity, group, { at, by, origin } = {}) {
  assertEntity(entity, 'entity');
  if (!KNOWN_GROUPS.includes(group)) throw new RangeError(`Unknown group "${group}".`);
  const clean = cleanStamp({ at, by, origin });
  if (!clean) throw new TypeError('A stamp needs an ISO "at", a device id in "by", and an origin of user, source or system.');
  return { ...entity, stamps: { ...(isRecord(entity.stamps) ? entity.stamps : {}), [group]: clean } };
}

// A copy of `stamps` with every `at` later than `maxMs` pulled back to it. Applied to stamps from another
// computer, so a clock running ahead cannot win every group for as long as it likes. Malformed stamps pass
// through untouched; cleanStamps drops them later.
function clampStamps(stamps, maxMs) {
  if (!isRecord(stamps)) return {};
  return Object.fromEntries(Object.entries(stamps).map(([group, value]) => {
    const time = isRecord(value) && typeof value.at === 'string' ? Date.parse(value.at) : NaN;
    return [group, Number.isNaN(time) || time <= maxMs ? value : { ...value, at: new Date(maxMs).toISOString() }];
  }));
}

module.exports = { GROUPS, CARD_GROUPS, NOTICE_GROUPS, mergeCard, mergeCards, mergeNotice, mergeNotices, toReplica, toNoticeReplica, stamp, clampStamps };
