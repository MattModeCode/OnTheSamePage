'use strict';

const fs = require('node:fs');
const { normalizeEvent, isVisible } = require('./activity/events.cjs');

const KEEP = 200;
const MAX_BYTES = 512 * 1024;

// The Activity page's history, kept as one JSON line per event so a restart (or a person
// debugging a sync) can still see what happened.
function openActivityLog(file) {
  const readAll = () => {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
    const events = [];
    for (const line of text.split('\n')) {
      try { const event = JSON.parse(line); if (event && typeof event.message === 'string') events.push(normalizeEvent(event)); } catch { /* a torn last line */ }
    }
    return events;
  };

  const trim = () => {
    try {
      if (fs.statSync(file).size <= MAX_BYTES) return;
      const events = readAll();
      const retained = new Set([...events.slice(-KEEP), ...events.filter(isVisible).slice(-KEEP)]);
      const output = events.filter((event) => retained.has(event)).map((event) => JSON.stringify(event));
      const temporary = `${file}.tmp`;
      fs.writeFileSync(temporary, output.join('\n') + '\n', { mode: 0o600 });
      fs.renameSync(temporary, file);
    } catch { /* nothing to trim */ }
  };

  return {
    read: () => readAll().slice(-KEEP),
    readVisible: () => readAll().filter(isVisible).slice(-KEEP),
    append(event) {
      try { fs.appendFileSync(file, `${JSON.stringify(event)}\n`, { mode: 0o600 }); trim(); }
      catch { /* losing a log line must never stop a sync */ }
    },
  };
}

module.exports = { openActivityLog, KEEP };
