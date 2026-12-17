'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, quiet } = require('./helpers');

const config = require('../src/config');
const remote = require('../src/api/remoteClient');

const GRID = { channelGrid: [{ id: 'ch-a', channelNumber: 1, name: 'A', decade: '80s', category: 'Cartoons' }], liveChannels: [] };

test('fetchConfigs asks every API and reports each one', async () => {
  const seen = [];
  const good = await serve((req, res) => {
    seen.push({ url: req.url, ua: req.headers['user-agent'] });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(GRID));
  });
  const wrong = await serve((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ hello: 'world' }));
  });
  const challenged = await serve((req, res) => {
    res.writeHead(403, { 'Content-Type': 'text/html', 'cf-mitigated': 'challenge' });
    res.end('<html>Just a moment...</html>');
  });
  const down = await serve(() => {});
  await down.close(); // a port nothing listens on

  const before = config.remoteApiUrls;
  const q = quiet();
  try {
    config.setRemoteApiUrls([good.url, wrong.url, challenged.url, down.url]);
    assert.deepEqual(remote.sources(), [good.url, wrong.url, challenged.url, down.url]);
    const results = await remote.fetchConfigs();
    assert.deepEqual(results.map((r) => r.ok), [true, false, false, false]);
    assert.deepEqual(results[0].config, GRID);
    assert.match(results[1].error, /unexpected/);
    assert.match(results[2].error, /Cloudflare/i, 'a Cloudflare challenge is named for what it is');
    assert.ok(results[3].error);
    assert.equal(seen[0].url, '/config');
    assert.match(seen[0].ua, /^SurfArr\//, 'requests identify themselves');
  } finally {
    q.restore();
    config.setRemoteApiUrls(before);
    await Promise.all([good.close(), wrong.close(), challenged.close()]);
  }
});

test('with no API configured there is nothing to ask', async () => {
  const before = config.remoteApiUrls;
  try {
    config.setRemoteApiUrls([]);
    assert.deepEqual(remote.sources(), []);
    assert.deepEqual(await remote.fetchConfigs(), []);
    assert.equal(await remote.fetchConfig(), null);
  } finally {
    config.setRemoteApiUrls(before);
  }
});
