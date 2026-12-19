'use strict';
// desktop.log in the app's userData dir: crashes, a renderer that went away and fullscreen changes, so the next
// "the app crashed" report has a trace. No Electron import: tests run it as is. Never throws.
const fs = require('node:fs');

const MAX_BYTES = 256 * 1024;

function appendLog(file, line, now = new Date()) {
  try {
    try { if (fs.statSync(file).size > MAX_BYTES) fs.renameSync(file, `${file}.1`); } catch { /* no log yet */ }
    fs.appendFileSync(file, `${now.toISOString()} ${String(line).replace(/\s+/g, ' ').slice(0, 2000)}\n`);
  } catch { /* logging must never take the app down */ }
}

module.exports = { appendLog, MAX_BYTES };
