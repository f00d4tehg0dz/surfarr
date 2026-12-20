'use strict';

// The whole web app, stood up the way index.js does it: route order, the
// admin guard, and what a client gets back when something goes wrong.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { stubDb, tmpDir, quiet } = require('./helpers');

const plugins = tmpDir();
process.env.PLUGINS_DIR = plugins;
process.env.REMOTE_API_URL = '';
delete process.env.ADMIN_TOKEN;
delete process.env.PLUGIN_ADMIN_KEY;
delete process.env.TRUST_PROXY;

const db = stubDb({
  reports: [],
  settings: { streamQuality: '720p', deviceName: 'Den TV', tunerCount: 3 },
  channels: [
    { id: 'ch-80s-cartoons', name: "80's Cartoons", channelNumber: 105, enabled: true, decade: '80s', category: 'cartoons', settings: {}, cachedVideos: [{ id: 'aaaaaaaaaaa', title: 'One', duration: 1200 }] },
  ],
});
const { createApp, errorHandler } = require('../src/app');

const publicDir = tmpDir();
let server;
let base;
test.before(async () => {
  await new Promise((r) => {
    server = createApp({ publicDir }).listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});

const json = async (url, init) => {
  const res = await fetch(base + url, init);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, type: res.headers.get('content-type') || '', text, data };
};
const post = (url, body, headers = {}) => json(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('the tuner endpoints answer at the root, for media servers', async () => {
  const d = await json('/discover.json');
  assert.equal(d.status, 200);
  assert.equal(d.data.FriendlyName, 'Den TV');
  assert.equal(d.data.TunerCount, 3);
  assert.match(d.data.LineupURL, /\/lineup\.json$/);
  assert.equal(d.data.LineupURL, `${d.data.BaseURL}/lineup.json`);
  // The device description the discovery broadcast points at
  const x = await fetch(`${base}/device.xml`);
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-type'), /xml/);
  const body = await x.text();
  assert.match(body, /<friendlyName>Den TV<\/friendlyName>/);
  assert.ok(body.includes(`<URLBase>${d.data.BaseURL}</URLBase>`));
  assert.ok(body.includes(`<UDN>uuid:${d.data.DeviceID}</UDN>`));

  const lineup = await json('/lineup.json');
  assert.equal(lineup.status, 200);
  assert.equal(lineup.data.length, 1);
  assert.equal(lineup.data[0].GuideNumber, '105');

  const epg = await json('/epg.xml');
  assert.equal(epg.status, 200);
  assert.match(epg.type, /application\/xml/);
  assert.match(epg.text, /^<\?xml/);
  assert.match(epg.text, /<channel id="ch105"/);

  const m3u = await json('/lineup.m3u');
  assert.equal(m3u.status, 200);
  assert.match(m3u.text, /^#EXTM3U/);
});

test('status says who may change things', async () => {
  const s = await json('/api/status');
  assert.equal(s.status, 200);
  assert.equal(s.data.status, 'ok');
  assert.equal(s.data.deviceName, 'Den TV');
  assert.equal(s.data.adminMode, 'local-network');
  assert.equal(s.data.activeStreams, 0);
  assert.equal(s.data.version, require('../package.json').version);
});

test('a body that is not JSON gets a JSON answer, not an HTML page with a stack trace', async () => {
  const bad = await post('/api/reports', '{"videoId": ');
  assert.equal(bad.status, 400);
  assert.match(bad.type, /application\/json/);
  assert.deepEqual(bad.data, { error: 'The request body is not valid JSON' });
  assert.ok(!/at .*\.js:\d+/.test(bad.text), 'no stack trace');

  const big = await post('/api/reports', { reason: 'x'.repeat(200 * 1024) });
  assert.equal(big.status, 413);
  assert.deepEqual(big.data, { error: 'The request body is too large' });
  // …while the IPTV picker is allowed its long channel lists
  const roomy = await post('/api/iptv/preview', { config: null, filler: 'x'.repeat(200 * 1024) });
  assert.equal(roomy.status, 400, 'read, then refused for what it says');
});

test('anything unknown under /api or /stream is a JSON 404, whatever the method', async () => {
  for (const [method, url] of [['GET', '/api/nope'], ['POST', '/api/nope'], ['DELETE', '/api/channels/x/y/z'], ['GET', '/stream/ch-not-there'], ['PUT', '/stream/x']]) {
    const r = await json(url, { method });
    assert.equal(r.status, 404, `${method} ${url}`);
    assert.match(r.type, /application\/json/, `${method} ${url}`);
    assert.ok(r.data && r.data.error, `${method} ${url}`);
  }
});

test('reads are open, changes need the local network', async () => {
  const far = { 'X-Forwarded-For': '203.0.113.9' };
  assert.equal((await json('/api/channels', { headers: far })).status, 200);
  assert.equal((await json('/api/settings', { headers: far })).status, 200);
  for (const [method, url] of [['PUT', '/api/settings'], ['POST', '/api/settings/sync'], ['POST', '/api/reports'], ['POST', '/api/plugins/install'], ['GET', '/api/debug/db'], ['GET', '/api/iptv/sources']]) {
    const r = await json(url, { method, headers: { 'Content-Type': 'application/json', ...far }, body: method === 'GET' ? undefined : '{}' });
    assert.equal(r.status, 403, `${method} ${url}`);
    assert.equal(r.data.code, 'PROXY_UNTRUSTED');
  }
  // From this machine it goes through
  assert.equal((await json('/api/debug/db')).status, 200);
});

test('every other address is the dashboard', async () => {
  const missing = await json('/guide');
  assert.equal(missing.status, 404);
  assert.match(missing.text, /Dashboard not built yet/);

  fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>SurfArr</title>');
  fs.writeFileSync(path.join(publicDir, 'app.js'), 'console.log(1)');
  for (const url of ['/', '/guide', '/settings?tab=iptv', '/apiary']) {
    const page = await json(url);
    assert.equal(page.status, 200, url);
    assert.match(page.text, /<title>SurfArr<\/title>/, url);
  }
  assert.equal((await json('/app.js')).text, 'console.log(1)');
});

test('an error a route throws is logged and answered plainly', () => {
  const q = quiet();
  const calls = [];
  const res = { headersSent: false, status(c) { calls.push(c); return this; }, json(b) { calls.push(b); return this; } };
  try {
    errorHandler(new Error('db.json is on fire at /secret/path'), { method: 'GET', path: '/api/x' }, res, () => {});
    assert.deepEqual(calls, [500, { error: 'Something went wrong on the server' }], 'no internals in the answer');
    assert.ok(q.lines.some((l) => /db\.json is on fire/.test(l)), 'but the log has them');
    calls.length = 0;
    errorHandler(Object.assign(new Error('Nope'), { status: 409 }), { method: 'POST', path: '/api/x' }, res, () => {});
    assert.deepEqual(calls, [409, { error: 'Nope' }]);
    // Already answering: hand it on, don't write twice
    let passed = null;
    errorHandler(new Error('late'), { method: 'GET', path: '/x' }, { headersSent: true }, (e) => { passed = e; });
    assert.equal(passed.message, 'late');
  } finally {
    q.restore();
  }
});
