'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

function tmpDir(prefix = 'surfarr-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Stand in for db/lowdb so modules that call getDb() work without a db.json.
// Call BEFORE requiring anything that requires ../src/db/lowdb.
function stubDb(data = {}) {
  const file = require.resolve('../src/db/lowdb');
  const db = {
    data: { startEpoch: Date.UTC(2024, 0, 1), channels: [], settings: { streamQuality: '720p' }, ...data },
    writes: 0,
    write: async () => {
      db.writes++;
    },
  };
  require.cache[file] = { id: file, filename: file, loaded: true, exports: { getDb: () => db, initDb: async () => db } };
  return db;
}

// A throwaway HTTP server. handler(req, res); returns { url, close }.
function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        port,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

// Silence console noise from the code under test; returns what was logged.
function quiet() {
  const saved = { log: console.log, warn: console.warn, error: console.error };
  const lines = [];
  for (const k of Object.keys(saved)) console[k] = (...a) => lines.push(`${k}: ${a.join(' ')}`);
  return {
    lines,
    restore: () => Object.assign(console, saved),
  };
}

const video = (id, duration, extra = {}) => ({ id, title: `Video ${id}`, duration, isDead: false, ...extra });

module.exports = { tmpDir, stubDb, serve, quiet, video };
