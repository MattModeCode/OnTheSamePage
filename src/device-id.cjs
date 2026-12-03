'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FILE = 'device-id';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// A stable random id for this computer, kept in the app data folder beside settings.json. Settings are
// validated field by field and would drop it, so it lives in its own file.
function getDeviceId(directory) {
  const file = path.join(directory, FILE);
  try {
    const saved = fs.readFileSync(file, 'utf8').trim().toLowerCase();
    if (UUID.test(saved)) return saved;
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`The device id could not be read: ${error.message}`);
  }
  const id = crypto.randomUUID();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${id}\n`, { mode: 0o600 });
  return id;
}

module.exports = { getDeviceId };
