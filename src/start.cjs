'use strict';

const path = require('node:path');
const { app } = require('electron');

// Some MCP clients drop ELECTRON_RUN_AS_NODE, which starts the whole app with mcp.cjs as its argument.
// Serve MCP then, with no window, Dock icon or second-instance signal to the copy already running.
if (process.argv.slice(1).some((arg) => path.basename(arg) === 'mcp.cjs')) {
  if (process.platform === 'darwin') app.setActivationPolicy('prohibited');
  require('./mcp.cjs').run().finally(() => app.exit(process.exitCode ?? 0));
} else {
  require('./main.cjs');
}
