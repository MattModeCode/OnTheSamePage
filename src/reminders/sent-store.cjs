'use strict';

// Remembers which reminders were shown, so a restart never repeats one. A key holds the card, its due time and the
// offset, so a card whose date moves gets its reminders again. Keys are dropped a day after the due time.

const fs = require('node:fs');
const path = require('node:path');

const KEEP_AFTER_DUE_MS = 24 * 60 * 60 * 1000;

function createSentStore(file) {
  let entries = {};
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      entries = Object.fromEntries(Object.entries(saved).filter(([key, dueMs]) => typeof key === 'string' && Number.isFinite(dueMs)));
    }
  } catch { /* first run, or a file to start over from */ }

  const dueOf = (key) => Date.parse(key.split('|')[1]);
  return {
    has: (key) => Object.hasOwn(entries, key),
    // Returns false when it could not be saved, so the caller can say so rather than repeat reminders silently.
    add(keys, now) {
      for (const key of keys) entries[key] = Number.isFinite(dueOf(key)) ? dueOf(key) : now;
      for (const [key, dueMs] of Object.entries(entries)) if (dueMs < now - KEEP_AFTER_DUE_MS) delete entries[key];
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        const temporary = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(temporary, JSON.stringify(entries), { mode: 0o600 });
        fs.renameSync(temporary, file);
        return true;
      } catch { return false; }
    },
  };
}

module.exports = { createSentStore };
