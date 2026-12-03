'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReplica, serializeReplica, parseReplica, replicaDigest, ReplicaError } = require('../src/replica/replica-file.cjs');

const ID = '11111111-1111-4111-8111-111111111111';
const card = (overrides = {}) => ({
  id: 'c1', source: 'avenue', sourceKey: 'k1', course: 'MATH', title: 'Quiz', kind: 'quiz', url: null, dueAt: null, sourceDueAt: null,
  duePinned: false, status: 'todo', doneBy: null, doneAt: null, progressDone: null, progressTotal: null, submittedAt: null,
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', stamps: {}, ...overrides,
});
const base = () => buildReplica({ deviceId: ID, name: 'Desk', platform: 'win32', now: new Date('2026-11-02T00:00:00Z'), cards: [card()] });

test('builds a schema 2 file with empty notices and read hashes', () => {
  const file = base();
  assert.equal(file.schema, 2);
  assert.deepEqual([file.notices, file.readHashes, file.requests], [[], [], []]);
  assert.equal(file.writtenAt, '2026-11-02T00:00:00.000Z');
});

test('never carries local-only columns', () => {
  const file = buildReplica({ deviceId: ID, name: 'x', platform: 'darwin', cards: [card({ calendarEventId: 'EVT', reopenMark: 'm' })] });
  const text = serializeReplica(file);
  assert.ok(!text.includes('calendarEventId') && !text.includes('reopenMark') && !text.includes('EVT'));
});

test('round-trips through parse', () => {
  const parsed = parseReplica(serializeReplica(base()));
  assert.equal(parsed.cards.length, 1);
  assert.equal(parsed.name, 'Desk');
  assert.equal(parsed.dropped, 0);
});

test('rejects the wrong schema, bad ids, bad JSON and oversized files', () => {
  const good = JSON.parse(serializeReplica(base()));
  assert.throws(() => parseReplica(JSON.stringify({ ...good, schema: 1 })), ReplicaError);
  assert.throws(() => parseReplica(JSON.stringify({ ...good, deviceId: 'nope' })), ReplicaError);
  assert.throws(() => parseReplica(JSON.stringify({ ...good, cards: 'x' })), ReplicaError);
  assert.throws(() => parseReplica(JSON.stringify({ ...good, writtenAt: 'never' })), ReplicaError);
  assert.throws(() => parseReplica('{nope'), ReplicaError);
  assert.throws(() => parseReplica('[]'), ReplicaError);
  assert.throws(() => parseReplica(JSON.stringify({ ...good, name: 'x'.repeat(6 * 1024 * 1024) })), /5 MB/);
});

test('drops invalid cards one by one and keeps the rest', () => {
  const good = JSON.parse(serializeReplica(base()));
  const cards = [card({ id: 'ok' }), card({ id: 'bad', status: 'weird' }), { nope: true }, card({ id: 'worse', source: 'evil' }), card({ id: 'k2', sourceKey: 'k2' })];
  const parsed = parseReplica(JSON.stringify({ ...good, cards }));
  assert.deepEqual(parsed.cards.map((c) => c.id), ['ok', 'k2']);
  assert.equal(parsed.dropped, 3);
});

test('cleans health, banner and requests', () => {
  const good = JSON.parse(serializeReplica(base()));
  const parsed = parseReplica(JSON.stringify({
    ...good,
    health: { avenue: { lastOkAt: '2026-11-01T00:00:00Z', lastAttemptAt: 'junk', lastError: 'e', auth: 'weird' }, 'BAD KEY': {} },
    banner: { site: 'avenue', mfaNumber: '42', at: '2026-11-01T00:00:00Z', extra: 'x' },
    requests: [{ id: 'r1', type: 'sync-now', site: 'avenue', at: '2026-11-01T00:00:00Z' }, { id: 'r2', type: 'rm-rf', site: 'avenue', at: '2026-11-01T00:00:00Z' },
      { id: 'r3', type: 'sign-in', site: 'echo', at: '2026-11-01T00:00:00Z', target: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
  }));
  assert.deepEqual(Object.keys(parsed.health), ['avenue']);
  assert.equal(parsed.health.avenue.auth, 'unknown');
  assert.equal(parsed.health.avenue.lastAttemptAt, null);
  assert.deepEqual(parsed.banner, { site: 'avenue', mfaNumber: '42', at: '2026-11-01T00:00:00.000Z' });
  assert.deepEqual(parsed.requests.map((r) => r.id), ['r1', 'r3']);
  for (const junk of ['Sign in', { site: 'avenue', mfaNumber: 'abc', at: '2026-11-01T00:00:00Z' }, { site: 'BAD', mfaNumber: '', at: '2026-11-01T00:00:00Z' }, { site: 'avenue', mfaNumber: '1', at: 'never' }]) {
    assert.equal(parseReplica(JSON.stringify({ ...good, banner: junk })).banner, null);
  }
  assert.deepEqual(parseReplica(JSON.stringify({ ...good, banner: { site: 'echo', mfaNumber: '', at: '2026-11-01T00:00:00Z' } })).banner.mfaNumber, '');
});

test('the digest ignores write times', () => {
  const a = base();
  const b = buildReplica({ deviceId: ID, name: 'Desk', platform: 'win32', now: new Date('2026-12-01T00:00:00Z'), cards: [card({ updatedAt: '2026-12-01T00:00:00.000Z' })] });
  assert.equal(replicaDigest(a), replicaDigest(b));
});

test('text from the other computer is quoted at most 60 characters in an error', () => {
  const good = JSON.parse(serializeReplica(base()));
  const long = `v${'x'.repeat(5000)}`;
  assert.throws(() => parseReplica(JSON.stringify({ ...good, schema: long })), (error) => error instanceof ReplicaError
    && error.message.includes(long.slice(0, 60)) && !error.message.includes(long.slice(0, 61)));
});
