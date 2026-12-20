'use strict';

// The rate limits, with small numbers so they can be reached in a test.

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.RATE_LIMIT_MAX_REQUESTS = '5';
process.env.RATE_LIMIT_WINDOW_MINUTES = '15';
process.env.SLOW_DOWN_AFTER = '100000';
process.env.LOG_LEVEL = 'silent';

const db = require('./fakeMongo').install();
const maintenance = require('../src/jobs/maintenance');
maintenance.checkVideo = async () => 'ok';
const config = require('../src/config');
const { createApp } = require('../src/app');

let server;
let base;
test.before(async () => {
  await new Promise((r) => {
    server = createApp().listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});

test('the limits come from the environment, with sane fallbacks', () => {
  assert.equal(config.rateLimit.max, 5);
  assert.equal(config.rateLimit.windowMs, 15 * 60 * 1000);
  assert.equal(config.slowDown.delayAfter, 100000);
  assert.equal(config.slowDown.delayMs(), 500);
  assert.equal(config.gridMode, 'static');
});

test('the health check is never limited; everything else is, with a JSON answer', async () => {
  for (let i = 0; i < 12; i++) assert.equal((await fetch(`${base}/health`)).status, 200);
  const seen = [];
  let last;
  for (let i = 0; i < 7; i++) {
    last = await fetch(`${base}/live`);
    seen.push(last.status);
  }
  assert.deepEqual(seen, [200, 200, 200, 200, 200, 429, 429]);
  const body = await last.json();
  assert.equal(body.error, 'Too Many Requests');
  assert.equal(body.retryAfter, 900);
  assert.match(body.message, /15 minutes/);
  assert.ok(last.headers.get('ratelimit') || last.headers.get('ratelimit-policy'), 'the standard headers say when to come back');
  assert.equal((await fetch(`${base}/health`)).status, 200, 'monitoring still gets through');
});
