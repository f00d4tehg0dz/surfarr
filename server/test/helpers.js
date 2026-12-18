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

// Can FFmpeg read from a server in THIS process? (Some sandboxes give it no
// sockets.) It has to be asked without blocking: spawnSync would freeze the
// very server it is trying to reach, and return only when it times out.
function ffmpegReaches(ffmpegPath, url) {
  const { spawn } = require('child_process');
  return new Promise((resolve) => {
    let err = '';
    const proc = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-i', url, '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
    const timer = setTimeout(() => proc.kill('SIGKILL'), 15000);
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, why: e.message }); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, why: err.trim().split('\n').pop() || `exit ${code}` });
    });
  });
}

const video = (id, duration, extra = {}) => ({ id, title: `Video ${id}`, duration, isDead: false, ...extra });

module.exports = { tmpDir, stubDb, serve, quiet, video, ffmpegReaches };
