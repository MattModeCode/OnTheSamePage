'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Some MCP clients drop ELECTRON_RUN_AS_NODE, which starts the whole app with mcp.cjs as its argument.
// Become the plain Node server they meant: no window, and macOS does not mistake it for the running app.
if (process.argv.slice(1).some((arg) => path.basename(arg) === 'mcp.cjs')) {
  const args = [path.join(__dirname, 'mcp.cjs')];
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  // Windows cannot replace a process, so there the server runs as a child on the same pipes.
  if (process.platform !== 'win32') process.execve(process.execPath, [process.execPath, ...args], env);
  require('electron').app.exit(spawnSync(process.execPath, args, { env, stdio: 'inherit', windowsHide: true }).status ?? 1);
} else {
  require('./main.cjs');
}
