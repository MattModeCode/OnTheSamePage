'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { spawn: nodeSpawn } = require('node:child_process');

// Shows the Mac menu bar icon through the helper app in Resources (see helpers/menu-bar.swift for why it is separate).
// Returns false when this build has no helper. onExit runs once if the helper cannot start or stops by itself.
function startMenuBar({ resources, tooltip, onClick, onOpen, onQuit, onExit, spawn = nodeSpawn, exists = fs.existsSync }) {
  const helper = path.join(resources, 'OnTheSamePageMenuBar.app', 'Contents', 'MacOS', 'OnTheSamePageMenuBar');
  if (!exists(helper)) return false;
  // Its stdin stays open for as long as this app runs; the helper quits when it closes.
  const child = spawn(helper, [tooltip], { stdio: ['pipe', 'pipe', 'ignore'] });
  let ended = false;
  const end = () => { if (!ended) { ended = true; onExit(); } };
  child.on('error', end);
  child.on('exit', end);
  child.stdin.on('error', () => {});
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const { action, bounds } = JSON.parse(line);
    if (action === 'click') onClick(bounds);
    else if (action === 'open') onOpen();
    else if (action === 'quit') onQuit();
  });
  return true;
}

module.exports = { startMenuBar };
