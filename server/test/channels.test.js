'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { quiet, video } = require('./helpers');

const config = require('../src/config');
const { mergeConfigs, COLLISION_RENUMBER_START } = require('../src/channels/mergeConfigs');
const { reconcileChannels, remotePluginChannels, expectedBuiltins } = require('../src/channels/reconcile');
const { buildChannelGrid } = require('../src/channels/channelGrid');
const media = require('../src/content/mediaSource');

test('parseApiUrls splits a list and tidies each URL', () => {
  assert.deepEqual(config.parseApiUrls('https://a.example/ , http://b.example:3001//\nhttps://c.example'), [
    'https://a.example',
    'http://b.example:3001',
    'https://c.example',
  ]);
  assert.deepEqual(config.parseApiUrls('https://a.example https://a.example'), ['https://a.example'], 'no duplicates');
  assert.deepEqual(config.parseApiUrls(''), []);
  assert.deepEqual(config.parseApiUrls(undefined), []);
});

test('parseApiUrls refuses what is not an http(s) URL, and says what it refused', () => {
  assert.deepEqual(config.parseApiUrls('ftp://a.example, nope, javascript:alert(1)'), []);
  const bad = config.invalidApiUrls('https://a.example, nope');
  assert.equal(bad.length, 1);
  assert.match(String(bad[0]), /nope/);
  assert.deepEqual(config.invalidApiUrls('https://a.example'), []);
});

test('an API address is a bare base URL: no login, no query, no fragment', () => {
  assert.deepEqual(config.parseApiUrls('https://user:secret@a.example'), []);
  assert.deepEqual(config.parseApiUrls('https://token@a.example'), []);
  assert.deepEqual(config.parseApiUrls('https://a.example/?x=1'), []);
  assert.deepEqual(config.parseApiUrls('https://a.example/#x'), []);
  assert.deepEqual(config.parseApiUrls('http://'), []);
  assert.deepEqual(config.parseApiUrls('https://a.example/api/v1/ http://10.0.0.5:3001'), ['https://a.example/api/v1', 'http://10.0.0.5:3001'], 'a path and a LAN address are fine');
  assert.equal(config.invalidApiUrls('https://user:secret@a.example').length, 1, 'and the Settings page is told which one it refused');
});

const grid = (id, n) => ({ id, channelNumber: n, name: id, decade: '80s', category: 'Cartoons' });
const live = (slug, n) => ({ slug, channelNumber: n, name: slug, videoId: 'abcdefghijk' });

test('mergeConfigs: the first API keeps its numbers, clashes move up', () => {
  const q = quiet();
  let merged;
  try {
    merged = mergeConfigs([
      { api: 'https://one', config: { channelGrid: [grid('ch-a', 1), grid('ch-b', 2)], liveChannels: [live('news', 200)] } },
      { api: 'https://two', config: { channelGrid: [grid('ch-b', 2), grid('ch-c', 1)], liveChannels: [live('music', 200)], pluginChannels: [{ id: 'p1', name: 'P1' }] } },
    ]);
  } finally {
    q.restore();
  }
  const byId = new Map(merged.channelGrid.map((c) => [c.id, c]));
  assert.equal(byId.get('ch-a').channelNumber, 1);
  assert.deepEqual(byId.get('ch-b').apis, ['https://one', 'https://two'], 'a channel both have is one channel');
  assert.ok(byId.get('ch-c').channelNumber >= COLLISION_RENUMBER_START);
  assert.equal(byId.get('ch-c').requestedChannelNumber, 1);
  const music = merged.liveChannels.find((l) => l.slug === 'music');
  assert.ok(music.channelNumber >= COLLISION_RENUMBER_START);
  assert.notEqual(music.channelNumber, byId.get('ch-c').channelNumber);
  assert.deepEqual(merged.pluginChannels.map((p) => p.id), ['p1']);
});

test('mergeConfigs with nothing usable is null', () => {
  assert.equal(mergeConfigs([]), null);
  assert.equal(mergeConfigs([{ api: 'x', config: null }, { api: 'y', config: { channelGrid: 'no' } }]), null);
  assert.equal(mergeConfigs(null), null);
});

test('reconcile: built-in grid when there is no API lineup', () => {
  const r = reconcileChannels([], [], null);
  assert.equal(r.source, 'local');
  assert.equal(r.channels.length, buildChannelGrid().length);
  assert.equal(r.added, r.channels.length);
  assert.equal(new Set(r.channels.map((c) => c.channelNumber)).size, r.channels.length, 'no two channels share a number');
  assert.equal(expectedBuiltins({ channelGrid: [] }).source, 'local', 'an empty API grid falls back too');
});

test('reconcile keeps what the user has: videos, settings, enabled', () => {
  const remote = { channelGrid: [grid('ch-a', 1), grid('ch-b', 2)] };
  const existing = [
    { id: 'ch-a', channelNumber: 9, name: 'old name', enabled: false, settings: { includeCommercials: true }, cachedVideos: [video('v', 60)] },
    { id: 'ch-gone', channelNumber: 3, name: 'gone', enabled: true, cachedVideos: [] },
  ];
  const r = reconcileChannels(existing, [], remote);
  assert.equal(r.source, 'api');
  assert.equal(r.added, 1);
  assert.equal(r.removed, 1);
  const a = r.channels.find((c) => c.id === 'ch-a');
  assert.equal(a.channelNumber, 1, 'number and name follow the lineup');
  assert.equal(a.name, 'ch-a');
  assert.equal(a.enabled, false);
  assert.equal(a.settings.includeCommercials, true);
  assert.equal(a.cachedVideos.length, 1);
});

test('reconcile moves a plugin off a number a built-in channel has', () => {
  const remote = { channelGrid: [grid('ch-a', 110)] };
  const plugin = { id: 'ch-plugin-x', isPlugin: true, channelNumber: 110, name: 'X', enabled: true, settings: {}, cachedVideos: [], pluginConfig: { configFile: 'x.json' } };
  const q = quiet();
  let r;
  try {
    r = reconcileChannels([], [plugin, { ...plugin, id: 'ch-plugin-y', name: 'Y', channelNumber: 111 }], remote);
  } finally {
    q.restore();
  }
  const x = r.channels.find((c) => c.id === 'ch-plugin-x');
  assert.equal(x.channelNumber, 600);
  assert.equal(x.requestedChannelNumber, 110);
  assert.equal(r.channels.find((c) => c.id === 'ch-plugin-y').channelNumber, 111);
  assert.equal(r.pluginCount, 2);
});

test('issue #13: adding break lists to an installed plugin switches its breaks on, once', () => {
  const remote = { channelGrid: [grid('ch-a', 1)] };
  const plugin = (pluginConfig, includeCommercials) => ({
    id: 'ch-plugin-mtv', isPlugin: true, channelNumber: 611, name: 'MTV', enabled: true, cachedVideos: [],
    settings: { shuffle: true, includeCommercials }, pluginConfig,
  });
  const withLists = { configFile: 'mtv.json', breakSources: { commercials: [{ url: 'x' }], bumpers: [] }, breaksEnabled: true };
  const find = (r) => r.channels.find((c) => c.id === 'ch-plugin-mtv');

  // Installed before it had lists, breaks off: the lists arrive
  const installed = [plugin({ configFile: 'mtv.json' }, false)];
  const first = find(reconcileChannels(installed, [plugin(withLists, true)], remote));
  assert.equal(first.settings.includeCommercials, true);
  assert.deepEqual(first.pluginConfig.breakSources.commercials, [{ url: 'x' }]);

  // The user switches breaks off in the dashboard: the next sync leaves that alone
  first.settings.includeCommercials = false;
  const second = find(reconcileChannels([first], [plugin(withLists, true)], remote));
  assert.equal(second.settings.includeCommercials, false);

  // "includeCommercials": false in the plugin file: never switched on for them
  const optedOut = find(reconcileChannels(installed, [plugin({ ...withLists, breaksEnabled: false }, false)], remote));
  assert.equal(optedOut.settings.includeCommercials, false);
});

test('reconcile refreshes a live channel from the API and an IPTV channel from its playlist', () => {
  const remote = { channelGrid: [grid('ch-a', 1)], liveChannels: [{ slug: 'news', channelNumber: 200, name: 'News', videoId: 'newid678901' }] };
  const iptv = (urls) => ({
    id: 'ch-iptv-tv-one', isLive: true, isIptv: true, iptvSource: 'tv', tvgId: 'one.tv', channelNumber: 1000, name: 'One', category: 'News',
    enabled: true, settings: { shuffle: false, includeCommercials: false }, streamUrls: urls, logoUrl: 'https://img/one.png',
    cachedVideos: [{ id: 'iptv:ch-iptv-tv-one', duration: 0 }], lastVideoSync: null,
  });
  const existing = [
    { id: 'ch-live-news', isLive: true, enabled: false, liveVideoId: 'oldid678901', cachedVideos: [{ id: 'oldid678901' }], settings: {} },
    { ...iptv([{ url: 'http://old/1' }]), enabled: false },
  ];
  const r = reconcileChannels(existing, [iptv([{ url: 'http://new/1' }, { url: 'http://new/2' }])], remote);
  const news = r.channels.find((c) => c.id === 'ch-live-news');
  assert.equal(news.liveVideoId, 'newid678901');
  assert.equal(news.cachedVideos[0].id, 'newid678901');
  assert.equal(news.enabled, false, 'still switched off');
  const one = r.channels.find((c) => c.id === 'ch-iptv-tv-one');
  assert.deepEqual(one.streamUrls.map((s) => s.url), ['http://new/1', 'http://new/2']);
  assert.equal(one.isIptv, true);
  assert.equal(one.logoUrl, 'https://img/one.png');
  assert.equal(one.enabled, false);
  // …and when the source goes away, so does the channel
  assert.equal(reconcileChannels(r.channels, [], remote).channels.some((c) => c.isIptv), false);
});

test('remotePluginChannels: plugins with no local config file', () => {
  const channels = [
    { id: 'a', isPlugin: true, pluginConfig: { configFile: 'a.json' } },
    { id: 'b', isPlugin: true, pluginConfig: {} },
    { id: 'c', isPlugin: true },
    { id: 'd' },
  ];
  assert.deepEqual(remotePluginChannels(channels).map((c) => c.id), ['b', 'c']);
  assert.deepEqual(remotePluginChannels(null), []);
});

test('mediaSource: archive ids round trip', () => {
  const id = media.archiveId('some-item', 'Season 1/Ep 01.mp4');
  assert.equal(id, 'ia:some-item/Season 1/Ep 01.mp4');
  assert.equal(media.isArchiveId(id), true);
  assert.equal(media.isArchiveId('dQw4w9WgXcQ'), false);
  assert.equal(media.isArchiveId(null), false);
  assert.deepEqual(media.parseArchiveId(id), { identifier: 'some-item', file: 'Season 1/Ep 01.mp4' });
  assert.equal(media.parseArchiveId('ia:nofile'), null);
  assert.equal(media.archiveFileUrl(id), 'https://archive.org/download/some-item/Season%201/Ep%2001.mp4');
  assert.equal(media.archiveThumbUrl(id), 'https://archive.org/services/img/some-item');
  assert.equal(media.archiveThumbUrl('dQw4w9WgXcQ'), '');
  assert.equal(media.sourceOf(id), 'archive');
  assert.equal(media.sourceOf('dQw4w9WgXcQ'), 'youtube');
});
