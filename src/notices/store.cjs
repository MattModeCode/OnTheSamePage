'use strict';

// Notices (announcements worth a glance) and the hashes of texts already sent to Claude, in their own
// SQLite file. Notices carry stamps like cards, so a dismiss made on one computer survives a source update
// and replicates to the other. Local-only tables: `seen` (texts judged without a call) and `queue`.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { NOTICE_GROUPS, mergeNotices, toNoticeReplica } = require('../replica/merge.cjs');
const { cardIdFor } = require('../board/card-id.cjs');
const { clipSummary, HASH } = require('./text.cjs');

const STATUSES = Object.freeze(['unread', 'read', 'dismissed']);
// Who wrote a summary, and whether the AI marked the post as one the student can skim. Local to this computer.
const SUMMARY_BY = Object.freeze(['ai', 'text']);
const PRIORITIES = Object.freeze(['normal', 'low']);
const MAX_TITLE = 200;
const MAX_COURSE = 60;
const MAX_URL = 500;
const MAX_HASHES = 5000;
const MAX_SEEN = 20000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS notices (
  id TEXT PRIMARY KEY,
  source_key TEXT NOT NULL UNIQUE,
  course TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  read_full INTEGER NOT NULL DEFAULT 0,
  posted_at TEXT,
  url TEXT,
  summary_by TEXT NOT NULL DEFAULT 'text',
  priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'read', 'dismissed')),
  updated_at TEXT NOT NULL,
  stamps TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS read_hashes (hash TEXT PRIMARY KEY, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS seen (hash TEXT PRIMARY KEY, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS failures (hash TEXT PRIMARY KEY, n INTEGER NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS queue (source_key TEXT PRIMARY KEY, item_json TEXT NOT NULL, queued_at TEXT NOT NULL);
`;

class NoticeError extends Error {}

const parseStamps = (text) => { try { const value = JSON.parse(text); return value && typeof value === 'object' ? value : {}; } catch { return {}; } };
const toNotice = (row) => row && ({
  id: row.id, sourceKey: row.source_key, course: row.course, title: row.title, summary: row.summary,
  readFull: Boolean(row.read_full), postedAt: row.posted_at, url: row.url, summaryBy: row.summary_by, priority: row.priority, status: row.status,
  updatedAt: row.updated_at, stamps: parseStamps(row.stamps),
});

const text = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const isoOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) throw new NoticeError('A notice time must be an ISO 8601 date.');
  return new Date(time).toISOString();
};
function cleanUrl(value) {
  if (value === null || value === undefined || value === '') return null;
  let url;
  try { url = new URL(String(value)); } catch { throw new NoticeError('A notice link must be a web address.'); }
  if (url.protocol !== 'https:' || url.href.length > MAX_URL) throw new NoticeError('A notice link must be a short https address.');
  return url.href;
}

// The content group as it is stored: every field cleaned the same way for local and replicated notices.
function cleanContent(input) {
  const title = text(input.title, MAX_TITLE);
  if (!title) throw new NoticeError('A notice needs a title.');
  return {
    course: text(input.course, MAX_COURSE), title, summary: clipSummary(input.summary),
    readFull: Boolean(input.readFull), postedAt: isoOrNull(input.postedAt), url: cleanUrl(input.url),
    summaryBy: SUMMARY_BY.includes(input.summaryBy) ? input.summaryBy : 'text',
    priority: PRIORITIES.includes(input.priority) ? input.priority : 'normal',
  };
}

function openNotices(file, { now = () => new Date(), deviceId = crypto.randomUUID() } = {}) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  // A file made before these columns existed gets them with their defaults.
  const columns = db.prepare('PRAGMA table_info(notices)').all().map((column) => column.name);
  if (!columns.includes('summary_by')) db.exec("ALTER TABLE notices ADD COLUMN summary_by TEXT NOT NULL DEFAULT 'text'");
  if (!columns.includes('priority')) db.exec("ALTER TABLE notices ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'");
  if (file !== ':memory:') fs.chmodSync(file, 0o600);

  const stampNow = (origin) => ({ at: now().toISOString(), by: deviceId, origin });
  const select = (where, ...params) => db.prepare(`SELECT * FROM notices ${where}`).all(...params).map(toNotice);
  const one = (id) => toNotice(db.prepare('SELECT * FROM notices WHERE id = ?').get(id));
  const must = (id) => one(id) || (() => { throw new NoticeError('No such notice.'); })();

  function write(notice) {
    db.prepare(`INSERT INTO notices (id, source_key, course, title, summary, read_full, posted_at, url, summary_by, priority, status, updated_at, stamps)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET course = excluded.course, title = excluded.title, summary = excluded.summary,
        read_full = excluded.read_full, posted_at = excluded.posted_at, url = excluded.url, summary_by = excluded.summary_by,
        priority = excluded.priority, status = excluded.status, updated_at = excluded.updated_at, stamps = excluded.stamps`)
      .run(notice.id, notice.sourceKey, notice.course, notice.title, notice.summary, Number(notice.readFull), notice.postedAt,
        notice.url, notice.summaryBy ?? 'text', notice.priority ?? 'normal', notice.status, notice.updatedAt, JSON.stringify(notice.stamps));
  }

  function setStatus(id, status) {
    const notice = must(id);
    if (notice.status === status || notice.status === 'dismissed') return notice;
    const stamp = stampNow('user');
    write({ ...notice, status, updatedAt: stamp.at, stamps: { ...notice.stamps, status: stamp } });
    return one(id);
  }

  const trim = (table, limit) => db.prepare(`DELETE FROM ${table} WHERE hash NOT IN (SELECT hash FROM ${table} ORDER BY at DESC, hash LIMIT ?)`).run(limit);

  return {
    deviceId,
    get: one,
    hasNotice: (sourceKey) => Boolean(one(cardIdFor(sourceKey))),

    list({ status } = {}) {
      if (status !== undefined && !STATUSES.includes(status)) throw new NoticeError('status must be unread, read or dismissed.');
      const rows = status ? select('WHERE status = ?', status) : select('');
      return rows.sort((a, b) => (b.postedAt ?? '').localeCompare(a.postedAt ?? '') || a.id.localeCompare(b.id));
    },

    changedSince(since) {
      const time = typeof since === 'string' ? Date.parse(since) : NaN;
      if (Number.isNaN(time)) throw new NoticeError('since must be an ISO 8601 time.');
      return select('WHERE updated_at >= ? ORDER BY updated_at, id', new Date(time).toISOString());
    },

    markRead: (id) => setStatus(id, 'read'),
    dismiss: (id) => setStatus(id, 'dismissed'),
    dismissAll() {
      const stamp = stampNow('user');
      return Number(db.prepare(`UPDATE notices SET status = 'dismissed', updated_at = ?,
        stamps = json_set(CASE WHEN json_valid(stamps) THEN stamps ELSE '{}' END, '$.status', json(?))
        WHERE status <> 'dismissed'`).run(stamp.at, JSON.stringify(stamp)).changes);
    },

    // One notice per source item. Identical content writes nothing, so a repeat sync never changes the
    // replica. A changed post rewrites the content group only; the reader's status is left alone.
    upsertFromSource({ sourceKey, ...content }) {
      if (!sourceKey) throw new NoticeError('A notice needs a source key.');
      const fields = cleanContent(content);
      const id = cardIdFor(sourceKey);
      const found = one(id);
      if (!found) {
        const stamp = stampNow('source');
        const stamps = Object.fromEntries(Object.keys(NOTICE_GROUPS).map((group) => [group, stamp]));
        write({ id, sourceKey, ...fields, status: 'unread', updatedAt: stamp.at, stamps });
        return { notice: one(id), change: 'created' };
      }
      if (NOTICE_GROUPS.content.every((field) => found[field] === fields[field])) {
        // Same words. Only who wrote them or the AI's mark may differ; that is local, so it carries no stamp and no change.
        if (found.summaryBy !== fields.summaryBy || found.priority !== fields.priority) write({ ...found, summaryBy: fields.summaryBy, priority: fields.priority });
        return { notice: one(id), change: 'unchanged' };
      }
      const stamp = stampNow('source');
      write({ ...found, ...fields, updatedAt: stamp.at, stamps: { ...found.stamps, content: stamp } });
      return { notice: one(id), change: 'updated' };
    },

    // Notices from another computer, merged group by group. Each one is checked before it is stored; a bad
    // one is skipped and the rest go in.
    applyReplica(remoteNotices) {
      if (!Array.isArray(remoteNotices)) throw new NoticeError('Replicated notices must be a list.');
      const changedIds = [];
      db.exec('BEGIN');
      try {
        for (const remote of remoteNotices) {
          let checked;
          try { checked = this.checkReplica(remote); } catch { continue; }
          const local = one(checked.id);
          const { notices, changedIds: changed } = mergeNotices(local ? [toNoticeReplica(local)] : [], [checked]);
          if (!changed.length) continue;
          const merged = notices[0];
          write({ ...merged, sourceKey: local?.sourceKey ?? checked.sourceKey, summaryBy: local?.summaryBy, priority: local?.priority, updatedAt: now().toISOString() });
          changedIds.push(checked.id);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return { changedIds };
    },

    checkReplica(remote) {
      if (!remote || typeof remote !== 'object' || typeof remote.id !== 'string' || !remote.id) throw new NoticeError('A replicated notice needs an id.');
      if (!STATUSES.includes(remote.status)) throw new NoticeError('A replicated notice has an unknown status.');
      return { ...remote, ...cleanContent(remote), sourceKey: `replica:${remote.id}` };
    },

    // Hashes of texts sent to Claude on any computer. Replicated, so neither computer sends one again.
    // Newest first, so a file that has to be cut keeps the most recent, as the local trim does.
    readHashes: () => db.prepare('SELECT hash FROM read_hashes ORDER BY at DESC, hash').all().map((row) => row.hash),
    hasHash: (hash) => Boolean(db.prepare('SELECT 1 FROM read_hashes WHERE hash = ?').get(hash)),
    // `hashes` newest first (as readHashes gives them): the order is kept by stamping each one a millisecond older.
    addHashes(hashes) {
      const valid = [...new Set(hashes)].filter((hash) => typeof hash === 'string' && HASH.test(hash));
      const insert = db.prepare('INSERT OR IGNORE INTO read_hashes (hash, at) VALUES (?, ?)');
      const start = now().getTime();
      let added = 0;
      valid.forEach((hash, index) => { added += Number(insert.run(hash, new Date(start - index).toISOString()).changes); });
      if (added) trim('read_hashes', MAX_HASHES);
      return added;
    },

    // Texts judged here without a call (older, short and plain, or a fallback). Local only.
    isSeen: (hash) => Boolean(db.prepare('SELECT 1 FROM seen WHERE hash = ?').get(hash)),
    markSeen(hash) {
      db.prepare('INSERT OR IGNORE INTO seen (hash, at) VALUES (?, ?)').run(hash, now().toISOString());
      trim('seen', MAX_SEEN);
    },

    // Failed reads per text. A text that fails twice is given up.
    failures: (hash) => db.prepare('SELECT n FROM failures WHERE hash = ?').get(hash)?.n ?? 0,
    addFailure(hash) {
      db.prepare('INSERT INTO failures (hash, n, at) VALUES (?, 1, ?) ON CONFLICT(hash) DO UPDATE SET n = n + 1, at = excluded.at').run(hash, now().toISOString());
      trim('failures', MAX_HASHES);
      return db.prepare('SELECT n FROM failures WHERE hash = ?').get(hash).n;
    },
    clearFailure: (hash) => db.prepare('DELETE FROM failures WHERE hash = ?').run(hash),

    // Once: texts read before the hash covered course and title (rows of the old ai_cache) count as seen.
    importLegacy(rows) {
      if (db.prepare("SELECT 1 FROM meta WHERE key = 'legacy-imported'").get()) return 0;
      const insert = db.prepare('INSERT OR IGNORE INTO seen (hash, at) VALUES (?, ?)');
      let added = 0;
      for (const row of rows) added += Number(insert.run(row.hash, row.at).changes);
      db.prepare("INSERT INTO meta (key, value) VALUES ('legacy-imported', ?)").run(now().toISOString());
      trim('seen', MAX_SEEN);
      return added;
    },

    // Deadline-looking texts that could not be read today. One entry per source item.
    enqueue(item) {
      db.prepare('INSERT OR REPLACE INTO queue (source_key, item_json, queued_at) VALUES (?, ?, ?)').run(item.noticeKey ?? item.key, JSON.stringify(item), now().toISOString());
    },
    queued: () => db.prepare('SELECT item_json FROM queue ORDER BY queued_at, source_key').all().map((row) => JSON.parse(row.item_json)),
    dequeue(keys) {
      const remove = db.prepare('DELETE FROM queue WHERE source_key = ?');
      for (const key of keys) remove.run(key);
    },

    close() { db.close(); },
  };
}

module.exports = { openNotices, NoticeError, STATUSES };
