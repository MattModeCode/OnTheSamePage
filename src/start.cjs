'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { app } = require('electron');

// Some MCP clients drop ELECTRON_RUN_AS_NODE, which starts the whole app with mcp.cjs as its argument.
// Serve MCP then, with no window, Dock icon or second-instance signal to the copy already running.
if (process.argv.slice(1).some((arg) => path.basename(arg) === 'mcp.cjs')) {
  if (process.platform === 'win32') {
    // Electron's main process cannot read stdin on Windows, so a plain Node process takes over the same pipes.
    const { status } = spawnSync(process.execPath, [path.join(__dirname, 'mcp.cjs')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit', windowsHide: true });
    app.exit(status ?? 1);
  } else {
    if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
    require('./mcp.cjs').run().finally(() => app.exit(process.exitCode ?? 0));
  }
} else {
  require('./main.cjs');
}
