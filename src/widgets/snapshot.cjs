'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { laneOf } = require('../board/lanes.cjs');

// The widget shows at most this many cards (the large one), so nothing more is written.
const MAX_CARDS = 8;

// Open cards of the Next 7 days lane that have a date: overdue first, then soonest.
// Undated cards stay on the board but a widget has nothing to count down to.
function buildSnapshot(cards, now = new Date()) {
  const open = cards
    .filter((card) => card.status === 'todo' && card.dueAt && laneOf(card, now) === 'next7')
    .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  // `total` lets the widget say "+N more" past the cards it carries.
  return {
    generatedAt: now.toISOString(),
    total: open.length,
    cards: open.slice(0, MAX_CARDS).map(({ id, course, title, dueAt, kind, source }) => ({ id, course, title, dueAt, kind, source })),
  };
}

// widget-writer (a signed helper in Resources) creates the App Group container, writes the file atomically
// and reloads the widgets. The helper is spawned with the group id and the snapshot on stdin.
function publishSnapshot(resources, groupId, snapshot, run = execFile) {
  return new Promise((resolve, reject) => {
    const child = run(path.join(resources, 'widget-writer'), [groupId], { timeout: 10_000 }, (error, _out, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).trim())); else resolve();
    });
    // A helper that exits early would otherwise raise EPIPE here; its exit callback already reports the failure.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(snapshot));
  });
}

// build/widget-group.txt ships into Resources; no file means this build has no widget.
function readGroupId(resources, read = fs.readFileSync) {
  try {
    const id = String(read(path.join(resources, 'widget-group.txt'), 'utf8')).trim();
    return /^[A-Z0-9]{10}\.[\w.-]+$/.test(id) ? id : null;
  } catch { return null; }
}

module.exports = { MAX_CARDS, buildSnapshot, publishSnapshot, readGroupId };
