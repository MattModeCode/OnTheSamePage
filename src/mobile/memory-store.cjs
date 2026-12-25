'use strict';

// The board and notices an iPhone keeps: in memory, saved whole by core.cjs after every write. They offer the
// replicator the same calls as the desktop's SQLite stores (src/board/store.cjs, src/notices/store.cjs) and
// run on the same shared rules, so a merge comes out the same on every device.

const { CARD_GROUPS, mergeCards, mergeNotices, toReplica, toNoticeReplica } = require('../replica/merge.cjs');
const {
  BoardError, cleanTitle, cleanCourse, cleanKind, cleanDue, checkedSubtasks, groupOf, checkedReplica, patchChanges, settleClash,
} = require('../board/card-rules.cjs');
const { NoticeError, checkedNotice } = require('../notices/notice-rules.cjs');

function openMemoryBoard({ cards = [], deviceId, now, makeId }) {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const get = (id) => byId.get(id);
  const must = (id) => get(id) || (() => { throw new BoardError('No such card.', 404); })();
  const put = (card) => { byId.set(card.id, card); return card; };
  const stampNow = () => ({ at: now().toISOString(), by: deviceId, origin: 'user' });
  const ownerOf = (sourceKey) => [...byId.values()].find((card) => card.sourceKey === sourceKey);
  // A title, course or type set by hand wins over what a site reports, as in the desktop's writeReplica.
  const store = (merged) => put({ ...merged, ...merged.edits, updatedAt: now().toISOString() });

  function update(id, fields) {
    const card = must(id);
    if (!Object.keys(fields).length) return card;
    const stamp = stampNow();
    const stamps = Object.fromEntries(Object.keys(fields).map((field) => [groupOf(field), stamp]));
    return put({ ...card, ...fields, updatedAt: stamp.at, stamps: { ...card.stamps, ...stamps } });
  }

  return {
    get,
    list: () => [...byId.values()].sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') || a.title.localeCompare(b.title)),

    // A ticket without a course goes out as it is; a computer works the course out and sends it back.
    create({ title, course, kind, dueAt, subtasks }) {
      const id = makeId();
      const due = cleanDue(dueAt);
      const steps = checkedSubtasks(subtasks);
      const stamp = stampNow();
      const stamps = Object.fromEntries(Object.keys(CARD_GROUPS).map((group) => [group, stamp]));
      delete stamps.edits;
      if (!steps.length) delete stamps.subtasks;
      return put({
        id, source: 'manual', sourceKey: `manual:${id}`, course: cleanCourse(course), title: cleanTitle(title), kind: cleanKind(kind), url: null,
        dueAt: due, sourceDueAt: due, duePinned: false, status: 'todo', doneBy: null, doneAt: null,
        progressDone: null, progressTotal: null, submittedAt: null, subtasks: steps, edits: {}, createdAt: stamp.at, updatedAt: stamp.at, stamps,
      });
    },
    patch: (id, input) => update(id, patchChanges(must(id), input)),
    markDone: (id) => (must(id).status === 'todo' ? update(id, { status: 'done', doneBy: 'user', doneAt: now().toISOString() }) : get(id)),
    reopen: (id) => (must(id).status === 'done' ? update(id, { status: 'todo', doneBy: null, doneAt: null }) : get(id)),

    applyReplica(remoteCards) {
      const checked = remoteCards.map((card) => checkedReplica(card, now().getTime()));
      const changedIds = [];
      const skippedIds = [];
      for (const remote of checked) {
        const owner = ownerOf(remote.sourceKey);
        if (owner && owner.id !== remote.id) { skippedIds.push(remote.id); continue; }
        const local = get(remote.id);
        const { cards: merged, changedIds: changed } = mergeCards(local ? [toReplica(local)] : [], [remote]);
        if (!changed.length) continue;
        store(toReplica(merged[0]));
        changedIds.push(remote.id);
      }
      return { changedIds, skippedIds };
    },

    resolveKeyClash(remoteCard) {
      const remote = checkedReplica(remoteCard, now().getTime());
      const local = ownerOf(remote.sourceKey);
      if (!local || local.id === remote.id) return { winnerId: remote.id, changed: false, orphanedEventId: null };
      const { keepId, localWins, merged, changed } = settleClash(local, remote, get(remote.id));
      if (changed) {
        if (!localWins) byId.delete(local.id);
        store(merged);
      }
      return { winnerId: keepId, changed, orphanedEventId: null };
    },
  };
}

function openMemoryNotices({ notices = [], deviceId, now }) {
  const byId = new Map(notices.map((notice) => [notice.id, notice]));

  function setStatus(id, status) {
    const notice = byId.get(id);
    if (!notice) throw new NoticeError('No such notice.');
    if (notice.status === status || notice.status === 'dismissed') return;
    const stamp = { at: now().toISOString(), by: deviceId, origin: 'user' };
    byId.set(id, { ...notice, status, stamps: { ...notice.stamps, status: stamp } });
  }

  return {
    list: () => [...byId.values()].sort((a, b) => (b.postedAt ?? '').localeCompare(a.postedAt ?? '') || a.id.localeCompare(b.id)),
    markRead: (id) => setStatus(id, 'read'),
    dismiss: (id) => setStatus(id, 'dismissed'),
    dismissAll() { for (const id of byId.keys()) setStatus(id, 'dismissed'); },

    applyReplica(remoteNotices) {
      const changedIds = [];
      for (const remote of remoteNotices) {
        let checked;
        try { checked = checkedNotice(remote); } catch { continue; }
        const local = byId.get(checked.id);
        const { notices: merged, changedIds: changed } = mergeNotices(local ? [toNoticeReplica(local)] : [], [checked]);
        if (!changed.length) continue;
        byId.set(checked.id, toNoticeReplica(merged[0]));
        changedIds.push(checked.id);
      }
      return { changedIds };
    },

    // Only computers read announcements for deadlines, so the phone keeps none of the "already read" hashes.
    readHashes: () => [],
    addHashes: () => 0,
  };
}

module.exports = { openMemoryBoard, openMemoryNotices };
