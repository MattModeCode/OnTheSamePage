'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TOKEN_BYTES = 32;
const TOKEN_FILE = 'api-token';

// The bearer token Vega presents. Created once, readable only by this user.
function loadOrCreateToken(directory) {
  const file = path.join(directory, TOKEN_FILE);
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) {
      // Re-asserted on every start, in case something widened it since it was made.
      if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
      return existing;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const token = crypto.randomBytes(TOKEN_BYTES).toString('hex');
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return token;
}

module.exports = { loadOrCreateToken, TOKEN_FILE };
