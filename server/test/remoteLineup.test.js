'use strict';

// Where the channel list comes from when one or more APIs are configured:
// fresh from each API, from its cached copy when it is down, and which
// plugin channels an API contributes.

const test = require('node:test');
const assert = require('node:assert/strict');
const { quiet } = require('./helpers');

process.env.REMOTE_API_URL = '';
const remoteClient = require('../src/api/remoteClient');
const { refreshRemoteConfig } = require('../src/channels/remoteConfig');
const { resolveRemotePlugins } = require('../src/channels/remotePlugins');

const A = 'https://a.example';
const B = 'https://b.example';
const grid = (n, from = 100) => Array.from({ length: n }, (_, i) => ({ id: `ch-${from + i}`, name: `Channel ${from + i}`, channelNumber: from + i, decade: '80s', category: 'cartoons' }));
const cfg = (channelGrid, extra = {}) => ({ startEpoch: 1704067200000, decades: ['80s'], categories: ['cartoons'], channelGrid, liveChannels: [], pluginChannels: [], secret: 'not kept', ...extra });

const real = { sources: remoteClient.sources, fetchConfigs: remoteClient.fetchConfigs, fetchPluginChannelsDetailed: remoteClient.fetchPluginChannelsDetailed };
let urls = [];
let answers = {};
let pluginAnswer = { list: [], failed: [] };
test.before(() => {
  remoteClient.sources = () => urls;
  remoteClient.fetchConfigs = async () => urls.map((api) => (answers[api] ? { api, ok: true, config: answers[api] } : { api, ok: false, error: 'ECONNREFUSED' }));
  remoteClient.fetchPluginChannelsDetailed = async () => pluginAnswer;
});
test.after(() => Object.assign(remoteClient, real));

const run = async (db) => {
  const q = quiet();
  try {
    return { ...(await refreshRemoteConfig(db)), log: q.lines };
  } finally {
    q.restore();
  }
};

test('no API configured: the built-in grid', async () => {
  urls = [];
  const db = { data: {} };
  const r = await run(db);
  assert.equal(r.remoteConfig, null);
  assert.match(r.source, /REMOTE_API_URL not set/);
});

test('one API: its lineup is used and remembered', async () => {
  urls = [A];
  answers = { [A]: cfg(grid(3), { liveChannels: [{ slug: 'x', videoId: 'aaaaaaaaaaa', channelNumber: 200 }] }) };
  const db = { data: {} };
  const r = await run(db);
  assert.equal(r.source, 'api');
  assert.equal(r.remoteConfig.channelGrid.length, 3);
  assert.match(r.remoteConfig.fetchedAt, /^\d{4}-/);
  assert.deepEqual(db.data.remoteConfigSources, [{ api: A, state: 'api', channels: 4 }]);
  assert.equal(db.data.remoteConfigBySource[A].config.secret, undefined, 'only the lineup is kept, not whatever else the API sent');
});

test('the API goes down: its last lineup stays on the air', async () => {
  urls = [A];
  answers = { [A]: cfg(grid(3)) };
  const db = { data: {} };
  const first = await run(db);
  answers = {};
  const r = await run(db);
  assert.match(r.source, /^cache \(\d+h old\)$/);
  assert.equal(r.remoteConfig.channelGrid.length, 3);
  assert.equal(r.remoteConfig.fetchedAt, first.remoteConfig.fetchedAt, 'the age shown is the age of the data');
  assert.equal(db.data.remoteConfigSources[0].state, 'cache');
  assert.equal(db.data.remoteConfigSources[0].error, 'ECONNREFUSED');
});

test('down and never seen: back to the built-in grid, and it says so', async () => {
  urls = [A];
  answers = {};
  const db = { data: {} };
  const r = await run(db);
  assert.equal(r.remoteConfig, null);
  assert.match(r.source, /API unreachable/);
  assert.deepEqual(db.data.remoteConfigSources, [{ api: A, state: 'down', error: 'ECONNREFUSED', channels: 0 }]);
  assert.ok(r.log.some((l) => /No API reachable/.test(l)));
});

test('two APIs: one down does not take the other one off, or its own cached channels', async () => {
  urls = [A, B];
  answers = { [A]: cfg(grid(2, 100)), [B]: cfg(grid(2, 300)) };
  const db = { data: {} };
  let r = await run(db);
  assert.equal(r.source, '2 APIs (2 live)');
  assert.equal(r.remoteConfig.channelGrid.length, 4);
  answers = { [A]: cfg(grid(2, 100)) };
  r = await run(db);
  assert.equal(r.source, '2 APIs (1 live, 1 cached)');
  assert.equal(r.remoteConfig.channelGrid.length, 4);
  assert.deepEqual(db.data.remoteConfigSources.map((s) => s.state), ['api', 'cache']);
});

test('an API removed in Settings is forgotten', async () => {
  urls = [A, B];
  answers = { [A]: cfg(grid(2, 100)), [B]: cfg(grid(2, 300)) };
  const db = { data: {} };
  await run(db);
  urls = [A];
  const r = await run(db);
  assert.deepEqual(Object.keys(db.data.remoteConfigBySource), [A]);
  assert.equal(r.remoteConfig.channelGrid.length, 2);
});

test('a database from before several APIs were possible keeps its cached lineup', async () => {
  urls = [A];
  answers = {};
  const db = { data: { remoteConfig: { fetchedAt: new Date(Date.now() - 3600000).toISOString(), ...cfg(grid(5)) } } };
  const r = await run(db);
  assert.equal(r.remoteConfig.channelGrid.length, 5);
  assert.match(r.source, /^cache/);
});

// --- plugin channels that live on an API ---------------------------------------------

const plugin = (pluginId, channelNumber, extra = {}) => ({ pluginId, name: `Plugin ${pluginId}`, channelNumber, ...extra });
const resolve = async (...args) => {
  const q = quiet();
  try {
    return await resolveRemotePlugins(...args);
  } finally {
    q.restore();
  }
};

test('plugin channels on an API become channels; a local pack of the same id wins', async () => {
  pluginAnswer = { list: [plugin('alpha', 500, { apis: [A] }), plugin('beta', 501), null, { name: 'no id' }], failed: [] };
  const out = await resolve([], [{ id: 'ch-plugin-beta' }], null);
  assert.deepEqual(out.map((c) => [c.id, c.channelNumber, c.isPlugin, c.enabled]), [['ch-plugin-alpha', 500, true, true]]);
  assert.deepEqual(out[0].apis, [A]);
  assert.deepEqual(out[0].pluginConfig, { videoSources: [] });
  assert.deepEqual(out[0].settings, { shuffle: true, includeCommercials: false });
});

test('a plugin channel whose API is down right now is kept', async () => {
  const existing = [
    { id: 'ch-plugin-fromdown', name: 'From the API that is down', channelNumber: 510, isPlugin: true, pluginConfig: { videoSources: [] }, apis: [B] },
    { id: 'ch-plugin-fromup', name: 'From the API that answered without it', channelNumber: 511, isPlugin: true, pluginConfig: { videoSources: [] }, apis: [A] },
    { id: 'ch-plugin-local', name: 'A local pack', channelNumber: 512, isPlugin: true, pluginConfig: { configFile: 'local.json' } },
  ];
  pluginAnswer = { list: [plugin('alpha', 500, { apis: [A] })], failed: [B] };
  const out = await resolve(existing, [], null);
  assert.deepEqual(out.map((c) => c.id).sort(), ['ch-plugin-alpha', 'ch-plugin-fromdown']);
  // Every API answered: what they no longer list is gone
  pluginAnswer = { list: [plugin('alpha', 500, { apis: [A] })], failed: [] };
  assert.deepEqual((await resolve(existing, [], null)).map((c) => c.id), ['ch-plugin-alpha']);
});

test('a plugin that mirrors a built-in channel is not listed twice', async () => {
  const remoteConfig = cfg([{ id: 'ch-standalone-toonami', name: 'Toonami', channelNumber: 520, isStandalone: true, standaloneSlug: 'toonami' }]);
  pluginAnswer = { list: [plugin('toonami', 900), plugin('same-number', 520), plugin('fine', 521)], failed: [] };
  const out = await resolve([], [], remoteConfig);
  assert.deepEqual(out.map((c) => c.id), ['ch-plugin-fine']);
});
