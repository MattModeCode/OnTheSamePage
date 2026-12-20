'use strict';

const fs = require('node:fs');

const SCHEMA_VERSION = 2;
const NEW_COLUMNS = Object.freeze([
  'done_by TEXT', 'progress_done INTEGER', 'progress_total INTEGER', 'submitted_at TEXT', 'url TEXT',
  'updated_at TEXT', "stamps TEXT NOT NULL DEFAULT '{}'", 'reopen_mark TEXT',
]);
const GROUPS = Object.freeze(['status', 'due', 'content', 'progress']);

// A copy of the v1 database, made once, before anything is altered. VACUUM INTO gives a consistent
// snapshot even with the write-ahead log in play.
function backupBeforeV2(db, file) {
  const backup = `${file}.pre-v2`;
  if (fs.existsSync(backup)) return false;
  const temporary = `${backup}.tmp`;
  fs.rmSync(temporary, { force: true });
  db.exec(`VACUUM INTO '${temporary.replace(/'/g, "''")}'`);
  fs.chmodSync(temporary, 0o600);
  fs.renameSync(temporary, backup);
  return true;
}

// v1 -> v2: columns are added in place, so ids, statuses, dates and calendar links are untouched.
// Every existing group is stamped with the card's last known time (a finished card's done time, else its
// creation) by this device. A finished or archived card's status was the user's doing; the rest is 'system'.
function migrateToV2(db, deviceId) {
  db.exec('BEGIN');
  try {
    // Per column, so a database that already has some of them (user_version still below 2) migrates.
    const have = new Set(db.prepare('PRAGMA table_info(cards)').all().map((column) => column.name));
    for (const column of NEW_COLUMNS) {
      if (!have.has(column.split(' ')[0])) db.exec(`ALTER TABLE cards ADD COLUMN ${column}`);
    }
    const update = db.prepare('UPDATE cards SET updated_at = ?, done_by = ?, stamps = ? WHERE id = ?');
    for (const row of db.prepare('SELECT id, status, created_at, done_at FROM cards').all()) {
      const at = row.done_at && row.done_at > row.created_at ? row.done_at : row.created_at;
      const stamps = Object.fromEntries(GROUPS.map((group) => [group, {
        at, by: deviceId, origin: group === 'status' && row.status !== 'todo' ? 'user' : 'system',
      }]));
      update.run(at, row.done_at ? 'user' : null, JSON.stringify(stamps), row.id);
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Additive v2 extension. Older boards keep their original timestamps and replica history.
function ensureTicketColumns(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(cards)').all().map((column) => column.name));
  if (!columns.has('subtasks')) db.exec("ALTER TABLE cards ADD COLUMN subtasks TEXT NOT NULL DEFAULT '[]'");
  if (!columns.has('edits')) db.exec("ALTER TABLE cards ADD COLUMN edits TEXT NOT NULL DEFAULT '{}'");
}

module.exports = { ensureTicketColumns, SCHEMA_VERSION, backupBeforeV2, migrateToV2 };
