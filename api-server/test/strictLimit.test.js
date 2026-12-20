'use strict';

// Reporting a video as dead is the one thing a stranger can ask the API to
// DO, so it has its own, tighter limit.

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.RATE_LIMIT_MAX_REQUESTS = '100000';
process.env.SLOW_DOWN_AFTER = '100000';
process.env.LOG_LEVEL = 'silent';

const db = require('./fakeMongo').install();
const maintenance = require('../src/jobs/maintenance');
let checks = 0;
maintenance.checkVideo = async () => {
  checks++;
  return 'ok';
};
const { createApp } = require('../src/app');

test('ten dead reports a minute per address, then no more reach YouTube', async () => {
  db.Video.docs = [{ id: 'aaaaaaaaaaa', isDead: false }];
  const server = await new Promise((r) => {
    const s = createApp().listen(0, '127.0.0.1', () => r(s));
  });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const seen = [];
    let last;
    for (let i = 0; i < 12; i++) {
      last = await fetch(`${base}/videos/aaaaaaaaaaa/dead`, { method: 'PATCH' });
      seen.push(last.status);
    }
    assert.deepEqual(seen, [...Array(10).fill(200), 429, 429]);
    assert.equal(checks, 10);
    assert.equal((await last.json()).retryAfter, 60);
    assert.equal((await fetch(`${base}/videos/decades`)).status, 200, 'reading is not affected');
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});
