'use strict';

// The dated-item ledger shared by the page-reading sources (Child's Math, LON-CAPA): one JSON file of
// every deadline seen, with the previous due date kept when one moves, plus a copy of each page read.

const fsp = require('node:fs/promises');
const path = require('node:path');

const MAX_SNAPSHOT_BYTES = 400 * 1024;

async function atomicWrite(file, content) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.part`;
  await fsp.writeFile(temporary, content, { mode: 0o600 });
  await fsp.rename(temporary, file);
}

async function loadLedger(file, label) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return { version: 1, items: {} };
    throw new Error(`The ${label} ledger could not be read, so nothing was synced. Check ${path.basename(file)} in the app data folder.`);
  }
}

// Keeps the latest copy of each page read, so a layout the parser does not understand can be
// fixed from the real markup instead of a guess.
async function snapshot(captureDir, index, page) {
  const name = `page-${index}.html`;
  await atomicWrite(path.join(captureDir, name), `<!-- ${page.url} -->\n${String(page.html || '').slice(0, MAX_SNAPSHOT_BYTES)}`);
  return name;
}

// `found` maps a stable key to { title, page, kind, dueAt, source }. Returns the items added and changed.
async function recordItems({ found, ledgerFile, label, now }) {
  const ledger = await loadLedger(ledgerFile, label);
  const stamp = now.toISOString();
  const items = { ...ledger.items };
  const added = [];
  const changed = [];
  for (const [key, item] of found) {
    const known = items[key];
    if (!known) added.push(item);
    else if (known.dueAt !== item.dueAt) changed.push(item);
    items[key] = {
      title: item.title, page: item.page, kind: item.kind, dueAt: item.dueAt, source: item.source,
      firstSeen: known?.firstSeen || stamp, lastSeen: stamp,
      previousDueAt: known && known.dueAt !== item.dueAt ? known.dueAt : known?.previousDueAt || null,
    };
  }
  await atomicWrite(ledgerFile, JSON.stringify({ version: 1, items }, null, 2));
  return { added, changed };
}

module.exports = { atomicWrite, loadLedger, snapshot, recordItems };
