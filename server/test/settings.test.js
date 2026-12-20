'use strict';

// The Settings page's API: what it reports and what it accepts.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { stubDb } = require('./helpers');

process.env.REMOTE_API_URL = '';
delete process.env.REMOTE_API_URLS;

const db = stubDb({
  lastSync: '2026-01-01T03:00:00.000Z',
  settings: { streamQuality: '720p', deviceName: 'SurfArr', tunerCount: 4 },
  channels: [{ id: 'a', enabled: true }, { id: 'b', enabled: false }, { id: 'c', enabled: true }],
});
const config = require('../src/config');
const dailySync = require('../src/jobs/dailySync');

let syncs = 0;
const realSync = dailySync.runDailySync;
dailySync.runDailySync = async () => {
  syncs++;
  return { channels: 3 };
};

let server;
let base;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/settings', require('../src/routes/settingsRoute'));
  await new Promise((r) => {
    server = app.listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${server.address().port}/api/settings`;
});
test.after(async () => {
  dailySync.runDailySync = realSync;
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});

const call = async (method, url = '', body) => {
  const res = await fetch(base + url, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
};

test('GET reports the settings and where the lineup comes from', async () => {
  const { status, data } = await call('GET');
  assert.equal(status, 200);
  assert.equal(data.deviceName, 'SurfArr');
  assert.equal(data.streamQuality, '720p');
  assert.equal(data.tunerCount, 4);
  assert.equal(data.channelCount, 3);
  assert.equal(data.enabledChannelCount, 2);
  assert.equal(data.lastSync, '2026-01-01T03:00:00.000Z');
  assert.deepEqual(data.remoteApiUrls, []);
  assert.deepEqual(data.remoteApiSources, []);
});

test('PUT changes what it is given and nothing else', async () => {
  const r = await call('PUT', '', { deviceName: '  Living Room  ', streamQuality: '1080p', tunerCount: '6', startEpoch: 1, channels: [], isAdmin: true });
  assert.deepEqual(r.data, { ok: true, syncStarted: false });
  assert.deepEqual(db.data.settings, { streamQuality: '1080p', deviceName: 'Living Room', tunerCount: 6 }, 'unknown keys are ignored');
  assert.equal(config.streamQuality, '1080p', 'the scaler reads it from config');
  assert.equal(db.data.channels.length, 3);
  assert.equal(syncs, 0);
  // Nothing sent: nothing changes
  assert.equal((await call('PUT', '', {})).status, 200);
  assert.equal((await call('PUT', '', [])).status, 200);
  assert.equal(db.data.settings.deviceName, 'Living Room');
});

test('PUT refuses values that would break the tuner', async () => {
  const before = JSON.stringify(db.data.settings);
  const bad = [
    { streamQuality: '4k' }, { streamQuality: 'constructor' }, { streamQuality: ['720p'] },
    { tunerCount: 0 }, { tunerCount: 33 }, { tunerCount: 'lots' }, { tunerCount: -1 },
    { deviceName: '' }, { deviceName: '   ' }, { deviceName: 'x'.repeat(61) }, { deviceName: 'TV\nSERVER: evil' }, { deviceName: '<b>TV</b>' }, { deviceName: 42 }, { deviceName: { a: 1 } },
    { remoteApiUrl: 'ftp://example.com' }, { remoteApiUrl: 'not a url' },
  ];
  for (const body of bad) {
    const r = await call('PUT', '', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.ok(r.data.error, JSON.stringify(body));
  }
  assert.equal(JSON.stringify(db.data.settings), before, 'a refused change changes nothing');
});

test('a new channel source starts a sync, the same one does not', async () => {
  const first = await call('PUT', '', { remoteApiUrl: 'https://api.example.com/, https://second.example.com' });
  assert.deepEqual(first.data, { ok: true, syncStarted: true });
  assert.deepEqual(config.remoteApiUrls, ['https://api.example.com', 'https://second.example.com']);
  assert.equal(db.data.settings.remoteApiUrlCustom, true);
  assert.equal(syncs, 1);
  assert.deepEqual((await call('PUT', '', { remoteApiUrl: 'https://api.example.com https://second.example.com' })).data, { ok: true, syncStarted: false });
  assert.equal(syncs, 1);
  // Emptying the box goes back to the default from the environment
  const back = await call('PUT', '', { remoteApiUrl: '' });
  assert.equal(back.data.syncStarted, true);
  assert.deepEqual(config.remoteApiUrls, []);
  assert.equal(db.data.settings.remoteApiUrlCustom, false);
});

test('POST /sync runs a sync now and reports a failure as one', async () => {
  syncs = 0;
  const ok = await call('POST', '/sync');
  assert.deepEqual(ok.data, { ok: true, channels: 3 });
  assert.equal(syncs, 1);
  dailySync.runDailySync = async () => {
    throw new Error('API unreachable');
  };
  const failed = await call('POST', '/sync');
  assert.equal(failed.status, 500);
  assert.deepEqual(failed.data, { error: 'API unreachable' });
});
