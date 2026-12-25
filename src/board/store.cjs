'use strict';

const UNDATED_SUBMISSION = '1970-01-01T00:00:00.000Z';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { laneOf, DAY_MS, ARCHIVE_AFTER_DAYS } = require('./lanes.cjs');
const { CARD_GROUPS, mergeCards, toReplica } = require('../replica/merge.cjs');
const { cardIdFor } = require('./card-id.cjs');
const {
  KINDS, BoardError, cleanTitle, cleanCourse, cleanKind, cleanDue, cleanCount, cleanUrl,
  checkedSubtasks, mergeSubtasks, groupOf, checkedReplica, patchChanges, settleClash,
} = require('./card-rules.cjs');
const { ensureTicketColumns, SCHEMA_VERSION, backupBeforeV2, migrateToV2 } = require('./migrate.cjs');
const { progressKey } = require('./auto-done.cjs');
const { MAX_SUBTASKS, cleanTicket, sameTicket } = require('../ai/ticket.cjs');
const { resolveCourse, DISCIPLINES } = require('./course.cjs');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_key TEXT NOT NULL UNIQUE,
  course TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'assignment',
  due_at TEXT,
  source_due_at TEXT,
  due_pinned INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'done', 'archived')),
  calendar_event_id TEXT,
  created_at TEXT NOT NULL,
  done_at TEXT
);
CREATE INDEX IF NOT EXISTS cards_status_due ON cards (status, due_at);
`;

const parseStamps = (text) => { try { const stamps = JSON.parse(text); return stamps && typeof stamps === 'object' ? stamps : {}; } catch { return {}; } };

// Card field -> column. Fields inside a replicated group are stamped when written; reopenMark is local only.
const COLUMNS = Object.freeze({
  source: 'source', sourceKey: 'source_key', course: 'course', title: 'title', kind: 'kind', url: 'url',
  dueAt: 'due_at', sourceDueAt: 'source_due_at', duePinned: 'due_pinned',
  status: 'status', doneBy: 'done_by', doneAt: 'done_at',
  progressDone: 'progress_done', progressTotal: 'progress_total', submittedAt: 'submitted_at',
  reopenMark: 'reopen_mark', subtasks: 'subtasks', edits: 'edits',
});
const toCard = (row) => row && ({
  id: row.id, source: row.source, sourceKey: row.source_key, course: row.course, title: row.title,
  kind: row.kind, url: row.url, dueAt: row.due_at, sourceDueAt: row.source_due_at, duePinned: Boolean(row.due_pinned),
  subtasks: JSON.parse(row.subtasks), edits: JSON.parse(row.edits),
  status: row.status, doneBy: row.done_by, doneAt: row.done_at,
  progressDone: row.progress_done, progressTotal: row.progress_total, submittedAt: row.submitted_at,
  calendarEventId: row.calendar_event_id, reopenMark: row.reopen_mark,
  createdAt: row.created_at, updatedAt: row.updated_at, stamps: parseStamps(row.stamps),
});

function sqlValue(field, value) {
  if (field === 'subtasks' || field === 'edits') return JSON.stringify(value);
  return field === 'duePinned' ? Number(Boolean(value)) : value ?? null;
}

function openBoard(file, { now = () => new Date(), makeId = () => crypto.randomUUID(), deviceId = crypto.randomUUID(), getCourseConfig = () => ({}) } = {}) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    const existed = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cards'").get());
    db.exec(SCHEMA);
    if (db.prepare('PRAGMA user_version').get().user_version < SCHEMA_VERSION) {
      if (existed && file !== ':memory:') backupBeforeV2(db, file);
      migrateToV2(db, deviceId);
    }
    ensureTicketColumns(db);
    if (file !== ':memory:') fs.chmodSync(file, 0o600);
  } catch (error) {
    db.close();
    throw error;
  }

  const select = (where, ...params) => db.prepare(`SELECT * FROM cards ${where}`).all(...params).map(toCard);
  const one = (id) => toCard(db.prepare('SELECT * FROM cards WHERE id = ?').get(id));
  const must = (id) => one(id) || (() => { throw new BoardError('No such card.', 404); })();
  const stampNow = (origin) => ({ at: now().toISOString(), by: deviceId, origin });
  const boardCourses = () => db.prepare("SELECT DISTINCT course FROM cards WHERE course <> '' AND source NOT IN ('childsmath', 'loncapa') ORDER BY course")
    .all().map(({ course }) => course);
  const subjectConfig = (overrides) => ({ ...getCourseConfig(), ...overrides, boardCourses: boardCourses() });
  const infer = (item, config) => cleanCourse(item.course) || resolveCourse(item, subjectConfig(config));

  // Every write goes through here. Fields in a replicated group stamp that group with the origin and
  // bump updatedAt; local-only fields (the reopen mark) do neither.
  function update(id, fields, origin) {
    const entries = Object.entries(fields);
    if (!entries.length) return;
    const card = must(id);
    const groups = new Set(entries.map(([field]) => groupOf(field)).filter(Boolean));
    const sets = entries.map(([field]) => `${COLUMNS[field]} = ?`);
    const values = entries.map(([field, value]) => sqlValue(field, value));
    if (groups.size) {
      const stamp = stampNow(origin);
      const stamps = { ...card.stamps, ...Object.fromEntries([...groups].map((group) => [group, stamp])) };
      sets.push('updated_at = ?', 'stamps = ?');
      values.push(stamp.at, JSON.stringify(stamps));
    }
    db.prepare(`UPDATE cards SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  }

  function insert(id, card, origin) {
    const stamp = stampNow(origin);
    const stamps = Object.fromEntries(Object.keys(CARD_GROUPS).map((group) => [group, stamp]));
    // An empty field from a newly discovered source must never replace a user's work on another device.
    delete stamps.edits;
    if (!card.subtasks?.length) delete stamps.subtasks;
    db.prepare(`INSERT INTO cards (id, source, source_key, course, title, kind, url, due_at, source_due_at, due_pinned, status, subtasks,
      progress_done, progress_total, submitted_at, created_at, updated_at, stamps)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'todo', ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, card.source, card.sourceKey, card.course, card.title, card.kind, card.url ?? null, card.dueAt, card.dueAt,
        JSON.stringify(card.subtasks ?? []), card.progressDone ?? null, card.progressTotal ?? null, card.submittedAt ?? null, stamp.at, stamp.at, JSON.stringify(stamps));
    return one(id);
  }

  function writeReplica(merged, local, reopened) {
    const stamp = now().toISOString();
    const row = {
      ...merged, ...merged.edits, calendarEventId: local?.calendarEventId ?? null, updatedAt: stamp,
      reopenMark: reopened ? progressKey(merged) : local?.reopenMark ?? null,
      createdAt: merged.createdAt ?? stamp,
    };
    db.prepare(`INSERT INTO cards (id, source, source_key, course, title, kind, url, due_at, source_due_at, due_pinned,
      subtasks, edits, status, done_by, done_at, progress_done, progress_total, submitted_at, calendar_event_id, reopen_mark, created_at, updated_at, stamps)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET subtasks = excluded.subtasks, edits = excluded.edits, source = excluded.source, source_key = excluded.source_key, course = excluded.course, title = excluded.title, kind = excluded.kind, url = excluded.url, due_at = excluded.due_at, source_due_at = excluded.source_due_at, due_pinned = excluded.due_pinned, status = excluded.status, done_by = excluded.done_by, done_at = excluded.done_at, progress_done = excluded.progress_done, progress_total = excluded.progress_total, submitted_at = excluded.submitted_at, calendar_event_id = excluded.calendar_event_id, reopen_mark = excluded.reopen_mark, created_at = excluded.created_at, updated_at = excluded.updated_at, stamps = excluded.stamps`)
      .run(row.id, row.source, row.sourceKey, row.course, row.title, row.kind, row.url, row.dueAt, row.sourceDueAt, Number(Boolean(row.duePinned)),
        JSON.stringify(row.subtasks), JSON.stringify(row.edits), row.status, row.doneBy, row.doneAt, row.progressDone, row.progressTotal, row.submittedAt, row.calendarEventId, row.reopenMark,
        row.createdAt, row.updatedAt, JSON.stringify(row.stamps));
  }

  return {
    deviceId,
    get: one,
    resolveCourse: infer,
    boardCourses,

    backfillCourses(pageEvidence = new Map()) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const config = subjectConfig();
        const changed = [];
        for (const card of select("WHERE trim(course) = ''")) {
          if ('course' in card.edits) continue;
          const page = pageEvidence.get(card.sourceKey);
          const course = resolveCourse({ ...card, page: page?.page, pageUrl: page?.source }, config);
          if (!course) continue;
          update(card.id, { course }, 'system');
          changed.push(card.id);
        }
        db.exec('COMMIT');
        return changed;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },

    list({ status, course } = {}) {
      const where = [];
      const params = [];
      if (status) { where.push('status = ?'); params.push(status); }
      if (course) { where.push('course = ? COLLATE NOCASE'); params.push(course); }
      const cards = select(where.length ? `WHERE ${where.join(' AND ')}` : '', ...params);
      return cards.sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.title.localeCompare(b.title));
    },

    // Cards written at or after `since` (an ISO time), oldest change first. The bound is inclusive so a
    // write in the same millisecond as the last one a client saw is never missed; clients dedupe by id.
    changedSince(since) {
      const time = typeof since === 'string' ? Date.parse(since) : NaN;
      if (Number.isNaN(time)) throw new BoardError('since must be an ISO 8601 time.');
      return select('WHERE updated_at >= ? ORDER BY updated_at, id', new Date(time).toISOString());
    },

    // A card typed in by the user, or by Vega on their behalf.
    create({ title, course, kind, dueAt, subtasks }) {
      const id = makeId();
      const due = cleanDue(dueAt);
      title = cleanTitle(title);
      return insert(id, { subtasks: checkedSubtasks(subtasks), source: 'manual', sourceKey: `manual:${id}`, course: infer({ course, title }), title, kind: cleanKind(kind), dueAt: due }, 'user');
    },

    createImported(input) {
      let ticket;
      try { ticket = cleanTicket(input); }
      catch (error) { throw new BoardError(error.message); }
      ticket.course = infer(ticket);
      // The IPC and HTTP handlers share this synchronous check and insert.
      const match = select('WHERE due_at IS ?', ticket.dueAt).find((card) => sameTicket(card, ticket));
      if (!match) return this.create(ticket);
      if (!ticket.subtasks?.length) return null;
      const subtasks = mergeSubtasks(match.subtasks, ticket.subtasks);
      if (JSON.stringify(subtasks) === JSON.stringify(match.subtasks)) return null;
      return { ...this.patch(match.id, { subtasks }), importUpdated: true };
    },

    // One card per source item. A repeat sighting only moves the date or renames; it never
    // reopens a card the user already finished. A date set by hand (an extension) holds until
    // the source itself reports a different date. A field the item leaves out (undefined) is kept.
    upsertFromSource(item, config) {
      const { source, sourceKey, title, kind, dueAt, url, progressDone, progressTotal, submittedAt } = item;
      if (!source || !sourceKey) throw new BoardError('A source card needs a source and a key.');
      const reportedCourse = cleanCourse(item.course);
      const fields = { course: reportedCourse || infer(item, config), title: cleanTitle(title), kind: cleanKind(kind), dueAt: cleanDue(dueAt) };
      const extras = {
        url: url === undefined ? undefined : cleanUrl(url),
        progressDone: progressDone === undefined ? undefined : cleanCount(progressDone, 'progressDone'),
        progressTotal: progressTotal === undefined ? undefined : cleanCount(progressTotal, 'progressTotal'),
        submittedAt: submittedAt === undefined ? undefined : cleanDue(submittedAt),
      };
      const found = toCard(db.prepare('SELECT * FROM cards WHERE source_key = ?').get(sourceKey));
      // An undated submission (the 1970 marker) never replaces a real date already on the card.
      if (found?.submittedAt && found.submittedAt !== UNDATED_SUBMISSION && extras.submittedAt === UNDATED_SUBMISSION) extras.submittedAt = undefined;
      if (!found) {
        const derived = cardIdFor(sourceKey);
        const id = one(derived) ? makeId() : derived;
        return { card: insert(id, { source, sourceKey, ...fields, ...extras }, 'source'), change: 'created' };
      }
      const fallback = Object.hasOwn(DISCIPLINES, source) ? DISCIPLINES[source] : '';
      if (found.course && (!fields.course || (!reportedCourse && fields.course === fallback)
        || (!reportedCourse && found.stamps.content?.origin === 'user' && !found.stamps.edits))) fields.course = found.course;
      Object.assign(fields, found.edits);
      const reported = fields.dueAt;
      const sourceMoved = found.sourceDueAt !== reported;
      const keepPinned = found.duePinned && !sourceMoved;
      const effective = keepPinned ? found.dueAt : reported;
      const moved = found.dueAt !== effective;
      const renamed = found.title !== fields.title || found.course !== fields.course || found.kind !== fields.kind;
      const wanted = {
        course: fields.course, title: fields.title, kind: fields.kind, ...extras,
        dueAt: effective, sourceDueAt: reported, duePinned: keepPinned,
      };
      const changes = Object.fromEntries(Object.entries(wanted).filter(([field, value]) => value !== undefined && value !== found[field]));
      const progressed = ['progressDone', 'progressTotal', 'submittedAt'].some((field) => field in changes);
      // The user's reopen holds only while the source still reports what it did at the time.
      const next = { ...found, ...changes };
      if (found.reopenMark && progressKey(next) !== found.reopenMark) changes.reopenMark = null;
      update(found.id, changes, 'source');
      if (!moved && !renamed && !sourceMoved && !progressed && !('url' in changes)) return { card: found, change: 'unchanged' };
      if (!moved && !renamed) return { card: one(found.id), change: progressed ? 'progressed' : 'updated' };
      return { card: one(found.id), change: moved ? 'moved' : 'renamed' };
    },

    patch(id, input) {
      const changes = patchChanges(must(id), input);
      update(id, changes, 'user');
      return one(id);
    },

    // A card ticked off by mistake goes back to the list. Archived cards stay archived: those include merged duplicates.
    // What the source reports at that moment is remembered, so automatic check-off waits for it to change.
    reopen(id) {
      const card = must(id);
      if (card.status !== 'done') return card;
      update(id, { status: 'todo', doneBy: null, doneAt: null, reopenMark: progressKey(card) }, 'user');
      return one(id);
    },

    markDone(id) {
      const card = must(id);
      if (card.status !== 'todo') return card;
      update(id, { status: 'done', doneBy: 'user', doneAt: now().toISOString() }, 'user');
      return one(id);
    },

    // The source finished the card ('done', doneBy auto) or shows it incomplete again ('todo').
    // The reopen is stamped 'system', not 'source': merge puts a source 'todo' below every auto
    // check-off, so it would never reach the other computer. It is only issued for a card that was
    // auto-done here, so it never undoes a finish by hand.
    setAutoStatus(id, status) {
      must(id);
      if (status === 'done') update(id, { status: 'done', doneBy: 'auto', doneAt: now().toISOString() }, 'source');
      else if (status === 'todo') update(id, { status: 'todo', doneBy: null, doneAt: null, reopenMark: null }, 'system');
      else throw new BoardError('An automatic status is done or todo.');
      return one(id);
    },

    // A structured source has found a deadline an earlier source (Claude) put on the board:
    // the card now belongs to the structured source, keeping its calendar event.
    rekey(id, { source, sourceKey }) {
      must(id);
      update(id, { source, sourceKey }, 'source');
      return one(id);
    },

    // `dropId` is a duplicate of `keepId`: the survivor takes over its calendar event when it has none,
    // and the duplicate is archived with its source key kept, so a later sync does not recreate it.
    absorb(keepId, dropId) {
      const keeper = must(keepId);
      const dropped = must(dropId);
      if (dropped.subtasks.length) {
        const subtasks = mergeSubtasks(keeper.subtasks, dropped.subtasks);
        if (subtasks.length > MAX_SUBTASKS) return null;
        update(keepId, { subtasks }, 'system');
      }
      if (!keeper.calendarEventId && dropped.calendarEventId) db.prepare('UPDATE cards SET calendar_event_id = ? WHERE id = ?').run(dropped.calendarEventId, keepId);
      update(dropId, { status: 'archived' }, 'system');
      db.prepare('UPDATE cards SET calendar_event_id = NULL WHERE id = ?').run(dropId);
      return one(keepId);
    },

    // The calendar link is local to this computer: it is neither stamped nor replicated.
    setCalendarEvent(id, eventId) {
      must(id);
      db.prepare('UPDATE cards SET calendar_event_id = ? WHERE id = ?').run(eventId, id);
      return one(id);
    },

    // Finished cards leave the Done lane after two weeks. The calendar event stays.
    archiveStale() {
      const cutoff = new Date(now().getTime() - ARCHIVE_AFTER_DAYS * DAY_MS).toISOString();
      const stale = select("WHERE status = 'done' AND done_at < ?", cutoff);
      for (const card of stale) update(card.id, { status: 'archived' }, 'system');
      return stale.length;
    },

    // Cards from another computer's replica, merged field group by field group. The local calendar link
    // stays. A card that arrives with the same source key as a different local card is skipped, not forced in.
    // A user reopen from elsewhere is remembered, so automatic check-off waits for the source to change.
    applyReplica(remoteCards) {
      if (!Array.isArray(remoteCards)) throw new BoardError('Replicated cards must be a list.');
      const checked = remoteCards.map((card) => checkedReplica(card, now().getTime()));
      const changedIds = [];
      const skippedIds = [];
      db.exec('BEGIN');
      try {
        for (const remote of checked) {
          const local = one(remote.id);
          const owner = db.prepare('SELECT id FROM cards WHERE source_key = ?').get(remote.sourceKey);
          const clash = owner && owner.id !== remote.id;
          if (clash) { skippedIds.push(remote.id); continue; }
          const { cards, changedIds: changed } = mergeCards(local ? [toReplica(local)] : [], [remote]);
          if (!changed.length) continue;
          const merged = toReplica(cards[0]);
          const reopened = merged.status === 'todo' && merged.stamps.status?.origin === 'user';
          writeReplica(merged, local, reopened);
          const course = !merged.course && !('course' in merged.edits) && infer(merged);
          if (course) update(remote.id, { course }, 'system');
          changedIds.push(remote.id);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return { changedIds, skippedIds };
    },

    // A replicated card whose source key already belongs to a different local card. One of the two survives
    // (see clash.cjs). The loser is merged into it as if it were the same card, every group by the rules in
    // merge.cjs, so a finish, a pinned date or a renamed title on either side is kept exactly as a normal merge
    // would keep it, and both computers end with the same card. The loser is removed.
    // The survivor keeps its own calendar event; the loser's moves over only when the survivor has none,
    // and otherwise comes back as orphanedEventId for the caller to remove from the calendar.
    resolveKeyClash(remoteCard) {
      const remote = checkedReplica(remoteCard, now().getTime());
      const local = toCard(db.prepare('SELECT * FROM cards WHERE source_key = ?').get(remote.sourceKey));
      if (!local || local.id === remote.id) return { winnerId: local?.id ?? remote.id, removedId: null, changed: false, orphanedEventId: null };
      // If the remote card's id already exists here under another key, its own history merges in first.
      const sameId = one(remote.id);
      const { keepId, localWins, merged, changed } = settleClash(local, remote, sameId);
      // The local card already holds everything the remote loser carries: nothing to write.
      if (!changed) return { winnerId: keepId, removedId: remote.id, changed: false, orphanedEventId: null };
      const winnerEvent = localWins ? local.calendarEventId ?? null : sameId?.calendarEventId ?? null;
      const loserEvent = localWins ? null : local.calendarEventId ?? null;
      const orphanedEventId = winnerEvent && loserEvent && winnerEvent !== loserEvent ? loserEvent : null;
      const holder = { calendarEventId: winnerEvent ?? loserEvent, reopenMark: localWins ? local.reopenMark : sameId?.reopenMark ?? null };
      db.exec('BEGIN');
      try {
        if (!localWins) db.prepare('DELETE FROM cards WHERE id = ?').run(local.id);
        writeReplica(merged, holder, merged.status === 'todo' && merged.stamps.status?.origin === 'user');
        const course = !merged.course && !('course' in merged.edits) && infer(merged);
        if (course) update(keepId, { course }, 'system');
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return { winnerId: keepId, removedId: localWins ? remote.id : local.id, changed: true, orphanedEventId };
    },

    lanes() {
      const at = now();
      return this.list().map((card) => ({ ...card, lane: laneOf(card, at) }));
    },

    close() { db.close(); },
  };
}

module.exports = { openBoard, BoardError, KINDS };
