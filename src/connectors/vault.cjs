'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { ConnectionError } = require('./oauth.cjs');

function credentialFile(store, secureStorage, filename) {
  const file = path.join(store.directory, filename);
  const read = () => fs.readFile(file).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  async function check() {
    if (!(await store.encryptionAvailable())) throw new ConnectionError('Secure storage is unavailable on this computer.');
  }
  return {
    exists: async () => Boolean(await read()),
    async load() {
      const content = await read();
      if (!content) return null;
      await check();
      return JSON.parse(secureStorage.decryptStringAsync
        ? (await secureStorage.decryptStringAsync(content)).result : secureStorage.decryptString(content));
    },
    async save(grant) {
      if (!grant) { await fs.rm(file, { force: true }); return; }
      await check();
      const content = JSON.stringify(grant);
      await store.write(filename, secureStorage.encryptStringAsync
        ? await secureStorage.encryptStringAsync(content) : secureStorage.encryptString(content));
    },
  };
}

module.exports = { credentialFile };
