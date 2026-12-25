'use strict';

// The iPhone app without its screens: the tickets on this phone and the link to the other devices. SwiftUI draws
// what view() returns and calls the actions; everything that touches the system comes in through `host`, so the
// whole thing runs under node --test beside the real desktop replicator.

const { openMemoryBoard, openMemoryNotices } = require('./memory-store.cjs');
const { createReplicator } = require('../replica/replicator.cjs');
const { createGithubRemote, CHECK_MESSAGES } = require('../replica/remote-github.cjs');
const { validateLinkToken, TOKEN_PAGE } = require('../replica/link-token.cjs');
const { laneOf } = require('../board/lanes.cjs');

const MAX_NAME = 60;
// Swift writes object keys in no fixed order, so subtasks are compared by value.
const comparable = (value) => JSON.stringify(Array.isArray(value) ? value.map(({ title, done }) => [title, done]) : value ?? null);

// host: { deviceId, load, save, token, saveToken, fetch, setTimer, clearTimer, randomId, log, changed, now? }
function createMobileCore(host) {
  const now = host.now ?? (() => new Date());
  const saved = JSON.parse(host.load() || '{}');
  let repo = saved.repo ?? '';
  let name = saved.name || 'iPhone';
  let replicator = null;
  const { deviceId } = host;
  const board = openMemoryBoard({ cards: saved.cards, deviceId, now, makeId: host.randomId });
  const notices = openMemoryNotices({ notices: saved.notices, deviceId, now });

  function save() {
    host.save(JSON.stringify({ repo, name, cards: board.list(), notices: notices.list() }));
    host.changed();
  }

  // Saved on the phone before it is sent, so a change made offline survives until the next sync.
  function changed() {
    save();
    replicator?.notifyChange();
  }

  const remoteFor = (target, getToken) => {
    const [owner, repoName, extra] = target.split('/');
    if (!owner || !repoName || extra !== undefined) throw new Error('Enter the sync repo as owner/name.');
    return createGithubRemote({ fetch: host.fetch, getToken, owner, repo: repoName, now: () => now().getTime() });
  };

  function start() {
    if (replicator || !repo || !host.token()) return;
    replicator = createReplicator({
      board, notices, deviceId, getInfo: () => ({ name, platform: 'ios' }),
      remote: remoteFor(repo, async () => host.token()),
      onApplied: save, onNotices: save, log: host.log, now,
      setTimer: host.setTimer, clearTimer: host.clearTimer, randomId: host.randomId,
    });
    replicator.onChange(host.changed);
    void replicator.start();
  }

  async function stop() {
    const running = replicator;
    replicator = null;
    await running?.stop();
  }

  const visible = ({ stamps, edits, sourceKey, calendarEventId, ...card }) => ({ ...card, lane: laneOf(card, now()) });

  return {
    start,

    view() {
      const cards = board.list().filter((card) => card.status !== 'archived');
      const status = replicator?.status();
      return {
        repo, name, linked: Boolean(repo && host.token()), tokenPage: TOKEN_PAGE,
        sync: { state: status?.state ?? 'off', lastPullAt: status?.lastPullAt ?? null, lastError: status?.lastError ?? '' },
        devices: (replicator?.peers() ?? []).map((peer) => ({ id: peer.deviceId, name: peer.name || 'Another device', platform: peer.platform, lastSeenAt: peer.writtenAt })),
        courses: [...new Set(cards.map((card) => card.course).filter(Boolean))].sort(),
        cards: cards.map(visible),
        notices: notices.list().filter((notice) => notice.status !== 'dismissed').map(({ stamps, ...notice }) => notice),
      };
    },

    // Checks the repo with the new token before anything is saved, so a typo never replaces a working link.
    async connect(input) {
      const token = validateLinkToken(input.token);
      const target = String(input.repo ?? '').trim();
      const outcome = await remoteFor(target, async () => token).checkRepo();
      if (outcome !== 'ok') throw new Error(CHECK_MESSAGES[outcome]);
      host.saveToken(token);
      await stop();
      repo = target;
      name = String(input.name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) || 'iPhone';
      save();
      start();
    },

    // The tickets stay on the phone, so changes that were never sent are not lost.
    async disconnect() {
      await stop();
      host.saveToken(null);
      repo = '';
      save();
    },

    syncNow: async () => { await replicator?.syncNow(); },
    flush: async () => { await replicator?.flush(); },

    create(input) { board.create(input); changed(); },
    // `changes` holds only what the person edited, so a field another device changed meanwhile is left alone.
    // `previous` is how those fields looked when editing began, as in the desktop's board:edit.
    edit(id, changes, previous) {
      const card = board.get(id);
      if (Object.keys(changes).some((key) => comparable(previous[key]) !== comparable(card?.[key]))) {
        throw new Error('This ticket changed while you were editing. Reopen it to see the latest version.');
      }
      board.patch(id, changes);
      changed();
    },
    done(id) { board.markDone(id); changed(); },
    reopen(id) { board.reopen(id); changed(); },
    // The title guards against a list that changed under the tap.
    toggleSubtask(id, index, title) {
      const subtasks = board.get(id)?.subtasks ?? [];
      if (subtasks[index]?.title !== title) throw new Error('This ticket changed on another device. Try again.');
      board.patch(id, { subtasks: subtasks.map((task, at) => (at === index ? { ...task, done: !task.done } : task)) });
      changed();
    },
    readNotice(id) { notices.markRead(id); changed(); },
    dismissNotice(id) { notices.dismiss(id); changed(); },
    dismissAllNotices() { notices.dismissAll(); changed(); },
  };
}

module.exports = { createMobileCore };
