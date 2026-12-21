'use strict';

// Copies the one browser library the player uses (mpegts.js, which plays an
// MPEG-TS stream in a web view) from node_modules into ui/vendor, where the
// page loads it from. Run by `npm run build` and by the workflow.

const fs = require('fs');
const path = require('path');

const from = path.join(__dirname, '..', 'node_modules', 'mpegts.js', 'dist', 'mpegts.js');
const to = path.join(__dirname, '..', 'ui', 'vendor', 'mpegts.js');
if (!fs.existsSync(from)) {
  console.error('mpegts.js is not installed. Run "npm install" in the player folder first.');
  process.exit(1);
}
fs.mkdirSync(path.dirname(to), { recursive: true });
fs.copyFileSync(from, to);
console.log(`mpegts.js → ui/vendor (${Math.round(fs.statSync(to).size / 1024)} KB)`);
