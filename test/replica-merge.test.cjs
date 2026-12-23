'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  GROUPS, mergeCard, mergeCards, mergeNotice, mergeNotices, toReplica, stamp,
} = require('../src/replica/merge.cjs');

// Small seeded generator (mulberry32) so every failure replays exactly.
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rng, list) => list[Math.floor(rng() * list.length)];
const shuffle = (rng, list) => {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};

const T = (n) => new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString();
const DEVICES = ['mac', 'laptop', 'desk'];
const ORIGINS = ['user', 'source', 'system'];

function randomStamp(rng) {
  // Few distinct instants and devices, so ties on every key part come up often.
  return rng() < 0.15 ? undefined : { at: T(Math.floor(rng() * 4)), by: pick(rng, DEVICES), origin: pick(rng, ORIGINS) };
}

function randomCard(rng, id = 'c1') {
  const status = pick(rng, ['todo', 'done', 'archived']);
  const stamps = {};
  for (const group of Object.keys(GROUPS)) {
    const value = randomStamp(rng);
    if (value) stamps[group] = value;
  }
  return {
    id,
    source: 'childsmath',
    sourceKey: `k-${id}`,
    course: pick(rng, ['MATH 1ZC3', 'PHYSICS 1D03']),
    title: pick(rng, ['Assignment #1', 'Assignment #2']),
    kind: pick(rng, ['assignment', 'quiz']),
    dueAt: pick(rng, [null, T(10), T(20)]),
    sourceDueAt: pick(rng, [null, T(10), T(20)]),
    duePinned: pick(rng, [true, false]),
    status,
    doneBy: status === 'done' ? pick(rng, ['user', 'auto']) : null,
    doneAt: status === 'done' ? pick(rng, [T(1), T(2)]) : null,
    subtasks: pick(rng, [[], [{ title: 'Draft', done: true }], [{ title: 'Revise', done: false }]]),
    edits: pick(rng, [{}, { course: 'MATH 1ZC3' }]),
    progressDone: pick(rng, [0, 3, 9]),
    progressTotal: 9,
    submittedAt: pick(rng, [null, T(3)]),
    url: pick(rng, [null, 'https://x.test/a']),
    createdAt: pick(rng, [T(0), T(1)]),
    updatedAt: pick(rng, [T(5), T(6), T(7)]),
    stamps,
  };
}

const sansLocal = (card) => toReplica(card);
const same = (a, b, message) => assert.deepEqual(sansLocal(a), sansLocal(b), message);
const RUNS = 400;

const baseCard = (overrides = {}) => ({
  id: 'c1', source: 'childsmath', sourceKey: 'k', course: 'MATH 1ZC3', title: 'Assignment #1', kind: 'assignment',
  dueAt: T(30), sourceDueAt: T(30), duePinned: false, status: 'todo', doneBy: null, doneAt: null,
  progressDone: 0, progressTotal: 9, submittedAt: null, url: null, createdAt: T(0), updatedAt: T(1), stamps: {},
  ...overrides,
});
const withStatus = (card, values, at, origin, by = 'mac') => stamp({ ...card, ...values }, 'status', { at, by, origin });
const DONE_USER = { status: 'done', doneBy: 'user', doneAt: T(4) };
const DONE_AUTO = { status: 'done', doneBy: 'auto', doneAt: T(4) };
const TODO = { status: 'todo', doneBy: null, doneAt: null };

test('merge is commutative', () => {
  const rng = seeded(1);
  for (let i = 0; i < RUNS; i += 1) {
    const a = randomCard(rng);
    const b = randomCard(rng);
    same(mergeCard(a, b), mergeCard(b, a), `run ${i}`);
  }
});

test('merge is associative across three replicas', () => {
  const rng = seeded(2);
  for (let i = 0; i < RUNS; i += 1) {
    const [a, b, c] = [randomCard(rng), randomCard(rng), randomCard(rng)];
    same(mergeCard(mergeCard(a, b), c), mergeCard(a, mergeCard(b, c)), `run ${i}`);
    same(mergeCard(mergeCard(a, c), b), mergeCard(mergeCard(c, b), a), `run ${i} reordered`);
  }
});

test('merge is idempotent', () => {
  const rng = seeded(3);
  for (let i = 0; i < RUNS; i += 1) {
    const a = randomCard(rng);
    assert.deepEqual(mergeCard(a, a), a, `run ${i}`);
    const once = mergeCard(a, randomCard(rng));
    assert.deepEqual(mergeCard(once, once), once);
  }
});

test('five replicas converge whatever order they are merged in', () => {
  const rng = seeded(4);
  for (let i = 0; i < 150; i += 1) {
    const replicas = Array.from({ length: 5 }, () => randomCard(rng));
    const fold = (order) => order.reduce((acc, next) => mergeCard(acc, next));
    const expected = sansLocal(fold(replicas));
    for (let shuffles = 0; shuffles < 6; shuffles += 1) {
      assert.deepEqual(sansLocal(fold(shuffle(rng, replicas))), expected, `run ${i}`);
    }
  }
});

test('replicas that exchange state in rounds end identical', () => {
  const rng = seeded(5);
  const replicas = Array.from({ length: 4 }, () => randomCard(rng));
  let state = replicas;
  for (let round = 0; round < 3; round += 1) {
    state = state.map((mine, index) => shuffle(rng, state.filter((_, other) => other !== index)).reduce(mergeCard, mine));
  }
  for (const card of state) same(card, state[0]);
});

test('a finished card is never reopened by a source-origin update', () => {
  const rng = seeded(6);
  for (let i = 0; i < RUNS; i += 1) {
    const origin = pick(rng, ['user', 'system', 'source']);
    const finished = withStatus(baseCard(), pick(rng, [DONE_USER, DONE_AUTO]), T(Math.floor(rng() * 4)), origin === 'source' ? 'user' : origin);
    const later = withStatus(baseCard(), pick(rng, [TODO, { status: 'archived', doneBy: null, doneAt: null }]), T(5 + Math.floor(rng() * 50)), 'source', 'desk');
    assert.equal(mergeCard(finished, later).status, 'done', `run ${i}`);
    assert.equal(mergeCard(later, finished).status, 'done', `run ${i} reversed`);
  }
});

test('a source todo does not undo a source auto check-off', () => {
  const checked = withStatus(baseCard(), DONE_AUTO, T(3), 'source');
  const reread = withStatus(baseCard(), TODO, T(9), 'source', 'laptop');
  assert.equal(mergeCard(checked, reread).status, 'done');
  assert.equal(mergeCard(reread, checked).status, 'done');
});

test('an auto check-off after a user reopen is accepted only when it is newer', () => {
  const reopened = withStatus(baseCard(), TODO, T(5), 'user');
  const older = withStatus(baseCard(), DONE_AUTO, T(3), 'source', 'laptop');
  const newer = withStatus(baseCard(), DONE_AUTO, T(7), 'source', 'laptop');
  assert.equal(mergeCard(reopened, older).status, 'todo');
  assert.equal(mergeCard(older, reopened).status, 'todo');
  assert.equal(mergeCard(reopened, newer).status, 'done');
  assert.equal(mergeCard(newer, reopened).status, 'done');
  const merged = mergeCard(reopened, newer);
  assert.deepEqual([merged.doneBy, merged.doneAt, merged.stamps.status.origin], ['auto', T(4), 'source']);
});

test('a user can finish or reopen over a newer source stamp', () => {
  const source = withStatus(baseCard(), TODO, T(9), 'source');
  const user = withStatus(baseCard(), DONE_USER, T(2), 'user');
  assert.equal(mergeCard(source, user).status, 'done');
  const reopen = withStatus(baseCard(), TODO, T(8), 'user');
  assert.equal(mergeCard(withStatus(baseCard(), DONE_USER, T(2), 'user'), reopen).status, 'todo');
});

test('the newer user decision wins between two users', () => {
  const done = withStatus(baseCard(), DONE_USER, T(2), 'user');
  const reopened = withStatus(baseCard(), TODO, T(6), 'user', 'laptop');
  for (const merged of [mergeCard(done, reopened), mergeCard(reopened, done)]) {
    assert.deepEqual([merged.status, merged.doneBy, merged.doneAt], ['todo', null, null]);
  }
});

test('status, doneBy and doneAt travel together, never torn across replicas', () => {
  const rng = seeded(7);
  for (let i = 0; i < RUNS; i += 1) {
    const merged = mergeCard(randomCard(rng), randomCard(rng));
    if (merged.status !== 'done') continue;
    assert.ok(merged.doneAt, 'a done card keeps the doneAt that was stamped with it');
    assert.ok(merged.doneBy);
  }
});

test('groups merge independently: a due edit and a status change both survive', () => {
  const a = stamp(baseCard({ dueAt: T(40), duePinned: true }), 'due', { at: T(5), by: 'mac', origin: 'user' });
  const b = withStatus(baseCard(), DONE_USER, T(6), 'user', 'laptop');
  const merged = mergeCard(a, b);
  assert.deepEqual([merged.dueAt, merged.duePinned, merged.status], [T(40), true, 'done']);
  assert.deepEqual(Object.keys(merged.stamps).sort(), ['due', 'status']);
});

test('a missing stamp loses to any stamp', () => {
  const unstamped = baseCard({ title: 'Unstamped' });
  const stamped = stamp(baseCard({ title: 'Stamped' }), 'content', { at: T(0), by: 'mac', origin: 'source' });
  assert.equal(mergeCard(unstamped, stamped).title, 'Stamped');
  assert.equal(mergeCard(stamped, unstamped).title, 'Stamped');
});

test('a malformed stamp counts as missing', () => {
  const broken = { ...baseCard({ title: 'Broken' }), stamps: { content: { at: 'not a date', by: 'mac', origin: 'user' } } };
  const stamped = stamp(baseCard({ title: 'Fine' }), 'content', { at: T(0), by: 'mac', origin: 'source' });
  assert.equal(mergeCard(broken, stamped).title, 'Fine');
  assert.deepEqual(mergeCard(broken, broken).stamps, {});
});

test('origin only breaks ties in time, then device, then status rank, then content', () => {
  const at = T(5);
  const make = (title, origin, by) => stamp(baseCard({ title }), 'content', { at, by, origin });
  assert.equal(mergeCard(make('S', 'source', 'zzz'), make('U', 'user', 'aaa')).title, 'U');
  assert.equal(mergeCard(make('A', 'user', 'aaa'), make('B', 'user', 'bbb')).title, 'B');
  const later = stamp(baseCard({ title: 'Later' }), 'content', { at: T(6), by: 'aaa', origin: 'source' });
  assert.equal(mergeCard(make('U', 'user', 'zzz'), later).title, 'Later', 'origin never beats a later time');
  const same = { at, by: 'mac', origin: 'user' };
  const todo = stamp(baseCard(), 'status', same);
  const archived = stamp({ ...baseCard(), status: 'archived' }, 'status', same);
  const done = stamp({ ...baseCard(), ...DONE_USER }, 'status', same);
  assert.equal(mergeCard(todo, done).status, 'done');
  assert.equal(mergeCard(done, archived).status, 'archived');
  const x = stamp(baseCard({ title: 'a' }), 'content', same);
  const y = stamp(baseCard({ title: 'b' }), 'content', same);
  assert.equal(mergeCard(x, y).title, 'b');
  assert.equal(mergeCard(y, x).title, 'b');
});

test('stamps in different time-zone spellings of one instant are equal', () => {
  const a = stamp(baseCard({ title: 'a' }), 'content', { at: '2026-11-01T00:05:00.000Z', by: 'mac', origin: 'user' });
  const b = stamp(baseCard({ title: 'b' }), 'content', { at: '2026-10-31T20:05:00-04:00', by: 'mac', origin: 'user' });
  assert.deepEqual(mergeCard(a, b), mergeCard(b, a));
});

test('createdAt keeps the earliest and updatedAt the latest', () => {
  const merged = mergeCard(baseCard({ createdAt: T(3), updatedAt: T(9) }), baseCard({ createdAt: T(1), updatedAt: T(4) }));
  assert.deepEqual([merged.createdAt, merged.updatedAt], [T(1), T(9)]);
});

test('calendarEventId is kept locally, never taken from the remote, and never leaves in a replica', () => {
  const local = baseCard({ calendarEventId: 'local-event' });
  const remote = { ...baseCard({ title: 'Renamed' }), calendarEventId: 'remote-event' };
  const remoteNewer = stamp(remote, 'content', { at: T(9), by: 'laptop', origin: 'user' });
  const merged = mergeCard(local, remoteNewer);
  assert.equal(merged.title, 'Renamed');
  assert.equal(merged.calendarEventId, 'local-event');
  assert.equal('calendarEventId' in mergeCard(baseCard(), remoteNewer), false, 'a card with no local event does not adopt the remote one');
  assert.equal('calendarEventId' in toReplica(local), false);
  assert.equal(JSON.stringify(toReplica({ ...local, extra: 'x' })).includes('event'), false);
  assert.equal('extra' in toReplica({ ...local, extra: 'x' }), false, 'only replicated fields are emitted');
  const { cards } = mergeCards([], [remoteNewer]);
  assert.equal('calendarEventId' in cards[0], false);
});

test('unknown ids are added and reported, known ids merge, local-only ids stay', () => {
  const kept = baseCard({ id: 'only-local' });
  const shared = withStatus(baseCard({ id: 'shared' }), TODO, T(1), 'user');
  const sharedRemote = withStatus(baseCard({ id: 'shared' }), DONE_USER, T(5), 'user', 'laptop');
  const fresh = baseCard({ id: 'fresh', title: 'New' });
  const { cards, changedIds } = mergeCards([kept, shared], [sharedRemote, fresh]);
  assert.deepEqual(cards.map((card) => card.id).sort(), ['fresh', 'only-local', 'shared']);
  assert.deepEqual(changedIds.sort(), ['fresh', 'shared']);
  assert.equal(cards.find((card) => card.id === 'shared').status, 'done');
  assert.equal(cards.find((card) => card.id === 'only-local'), kept);
});

test('changedIds ignores updatedAt and lists nothing when the remote has nothing new', () => {
  const rng = seeded(8);
  const card = randomCard(rng);
  assert.deepEqual(mergeCards([card], [{ ...card, updatedAt: T(59) }]).changedIds, []);
  const stale = { ...withStatus(baseCard(), TODO, T(1), 'user'), updatedAt: T(99) };
  const current = withStatus(baseCard(), DONE_USER, T(5), 'user');
  assert.deepEqual(mergeCards([current], [stale]).changedIds, []);
});

test('mergeCards gives the same cards whichever side is local', () => {
  const rng = seeded(9);
  for (let i = 0; i < 100; i += 1) {
    const ids = ['a', 'b', 'c', 'd'];
    const left = ids.filter(() => rng() < 0.7).map((id) => randomCard(rng, id));
    const right = ids.filter(() => rng() < 0.7).map((id) => randomCard(rng, id));
    const byId = (list) => list.map(toReplica).sort((x, y) => x.id.localeCompare(y.id));
    assert.deepEqual(byId(mergeCards(left, right).cards), byId(mergeCards(right, left).cards), `run ${i}`);
  }
});

test('inputs are never mutated', () => {
  const rng = seeded(10);
  const a = randomCard(rng);
  const b = randomCard(rng);
  const before = JSON.stringify([a, b]);
  mergeCard(a, b);
  mergeCards([a], [b]);
  toReplica(a);
  stamp(a, 'status', { at: T(1), by: 'mac', origin: 'user' });
  assert.equal(JSON.stringify([a, b]), before);
});

test('stamp returns a new card with only that group stamped, and validates its input', () => {
  const card = baseCard();
  const stamped = stamp(card, 'due', { at: '2026-11-01T00:00:00Z', by: 'mac', origin: 'user' });
  assert.notEqual(stamped, card);
  assert.deepEqual(card.stamps, {});
  assert.deepEqual(stamped.stamps, { due: { at: '2026-11-01T00:00:00.000Z', by: 'mac', origin: 'user' } });
  assert.throws(() => stamp(card, 'colour', { at: T(1), by: 'mac', origin: 'user' }), /Unknown group/);
  assert.throws(() => stamp(card, 'due', { at: 'soon', by: 'mac', origin: 'user' }), /stamp needs/);
  assert.throws(() => stamp(card, 'due', { at: T(1), by: '', origin: 'user' }), /stamp needs/);
  assert.throws(() => stamp(card, 'due', { at: T(1), by: 'mac', origin: 'robot' }), /stamp needs/);
  assert.throws(() => stamp(null, 'due', {}), /text id/);
});

test('merging different ids or non-cards is refused', () => {
  assert.throws(() => mergeCard(baseCard({ id: 'a' }), baseCard({ id: 'b' })), /different ids/);
  assert.throws(() => mergeCard(null, baseCard()), /local/);
  assert.throws(() => mergeCard(baseCard(), { title: 'no id' }), /remote/);
  assert.throws(() => mergeCards('x', []), /arrays/);
});

test('the groups are the documented ones', () => {
  assert.deepEqual(GROUPS, {
    status: ['status', 'doneBy', 'doneAt'],
    due: ['dueAt', 'sourceDueAt', 'duePinned'],
    content: ['course', 'title', 'kind', 'url', 'source', 'sourceKey'],
    progress: ['progressDone', 'progressTotal', 'submittedAt'],
    subtasks: ['subtasks'],
    edits: ['edits'],
  });
});

// Notices.
const baseNotice = (overrides = {}) => ({
  id: 'n1', course: 'MATH 1ZC3', title: 'Midterm room', summary: 'Room changed', readFull: 'Full text', postedAt: T(0),
  url: 'https://x.test/n', status: 'unread', stamps: {}, ...overrides,
});

function randomNotice(rng) {
  const stamps = {};
  for (const group of ['status', 'content']) {
    const value = randomStamp(rng);
    if (value) stamps[group] = value;
  }
  return baseNotice({
    status: pick(rng, ['unread', 'read', 'dismissed']), title: pick(rng, ['A', 'B', 'C']),
    summary: pick(rng, ['s1', 's2']), stamps,
  });
}

test('notice merge is commutative, associative and idempotent', () => {
  const rng = seeded(11);
  for (let i = 0; i < RUNS; i += 1) {
    const [a, b, c] = [randomNotice(rng), randomNotice(rng), randomNotice(rng)];
    assert.deepEqual(mergeNotice(a, b), mergeNotice(b, a), `commutative ${i}`);
    assert.deepEqual(mergeNotice(mergeNotice(a, b), c), mergeNotice(a, mergeNotice(b, c)), `associative ${i}`);
    assert.deepEqual(mergeNotice(a, a), a, `idempotent ${i}`);
  }
});

test('a notice read on one computer and edited at the source on another keeps both changes', () => {
  const read = stamp(baseNotice({ status: 'read' }), 'status', { at: T(5), by: 'mac', origin: 'user' });
  const edited = stamp(baseNotice({ title: 'Midterm room moved' }), 'content', { at: T(6), by: 'laptop', origin: 'source' });
  const merged = mergeNotice(read, edited);
  assert.deepEqual([merged.status, merged.title], ['read', 'Midterm room moved']);
  assert.equal('updatedAt' in merged, false);
});

test('notices add unknown ids and report what changed', () => {
  const have = baseNotice();
  const dismissed = stamp(baseNotice({ status: 'dismissed' }), 'status', { at: T(5), by: 'laptop', origin: 'user' });
  const fresh = baseNotice({ id: 'n2' });
  const { notices, changedIds } = mergeNotices([have], [dismissed, fresh]);
  assert.deepEqual(notices.map((notice) => [notice.id, notice.status]), [['n1', 'dismissed'], ['n2', 'unread']]);
  assert.deepEqual(changedIds, ['n1', 'n2']);
  assert.deepEqual(mergeNotices(notices, notices).changedIds, []);
});
