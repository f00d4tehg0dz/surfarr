'use strict';

// Small modules: the request cache, the local commercials folder, the default
// database, the debug tools, and files that must stay the same in two places.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const express = require('express');
const { stubDb, tmpDir, quiet } = require('./helpers');

const commercialsDir = tmpDir();
process.env.COMMERCIALS_DIR = commercialsDir;
process.env.REMOTE_API_URL = '';
process.env.CACHE_REFRESH_HOURS = '1';

const db = stubDb({
  reports: [{ id: 'r1' }],
  lastSync: '2026-01-01T03:00:00.000Z',
  channels: [
    { id: 'ch-80s-cartoons', name: "80's Cartoons", channelNumber: 105, enabled: true, decade: '80s', category: 'cartoons', settings: {}, cachedVideos: [
      { id: 'aaaaaaaaaaa', title: 'One', duration: 1200 }, { id: 'bbbbbbbbbbb', title: 'Two', duration: 0 }, { id: 'ccccccccccc', title: 'Three', duration: 900, isDead: true }] },
    { id: 'ch-empty', name: 'Empty', channelNumber: 106, enabled: false, settings: {}, cachedVideos: [] },
    { id: 'ch-iptv-tv-one', name: 'One', channelNumber: 1000, enabled: true, isLive: true, isIptv: true, iptvSource: 'tv', iptvProfile: 'proxy', settings: {},
      streamUrls: [{ url: 'https://provider.example/USER/SECRETTOKEN/1', headers: {} }, { url: 'https://backup.example/SECRETTOKEN/1', headers: {} }], cachedVideos: [{ id: 'x', title: 'One', duration: 0 }] },
    { id: 'ch-iptv-tv-none', name: 'None', channelNumber: 1001, enabled: true, isLive: true, isIptv: true, iptvSource: 'tv', settings: {}, streamUrls: [], cachedVideos: [] },
    { id: 'ch-live-x', name: 'Live X', channelNumber: 200, enabled: true, isLive: true, liveVideoId: 'lllllllllll', liveOnline: false, settings: {}, cachedVideos: [] },
  ],
});
const config = require('../src/config');

// --- api/cache ----------------------------------------------------------------------

test('the request cache remembers per decade and category, and forgets on time', (t) => {
  const cache = require('../src/api/cache');
  cache.invalidate();
  assert.equal(cache.get('80s', 'cartoons'), null);
  cache.set('80s', 'cartoons', [1, 2]);
  cache.set('90s', 'cartoons', [3]);
  assert.deepEqual(cache.get('80s', 'cartoons'), [1, 2]);
  assert.equal(cache.size(), 2);
  cache.invalidate('80s', 'cartoons');
  assert.equal(cache.get('80s', 'cartoons'), null);
  assert.deepEqual(cache.get('90s', 'cartoons'), [3]);
  cache.invalidate('80s'); // half a key means everything
  assert.equal(cache.size(), 0);

  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
  cache.set('80s', 'cartoons', ['fresh']);
  t.mock.timers.setTime(Date.UTC(2026, 0, 1) + config.cacheRefreshHours * 3600000 - 1000);
  assert.deepEqual(cache.get('80s', 'cartoons'), ['fresh']);
  t.mock.timers.setTime(Date.UTC(2026, 0, 1) + config.cacheRefreshHours * 3600000 + 1000);
  assert.equal(cache.get('80s', 'cartoons'), null, 'stale');
  assert.equal(cache.size(), 0, 'and dropped');
});

// --- local commercials ------------------------------------------------------------------

const haveFfmpeg = spawnSync(config.ffmpegPath, ['-version']).status === 0 && spawnSync(config.ffprobePath || 'ffprobe', ['-version']).status === 0;

test('a commercial break is picked from the files in the commercials folder', { skip: haveFfmpeg ? false : 'ffmpeg is not installed here' }, async () => {
  const commercials = require('../src/streaming/commercials');
  assert.equal(commercials.hasCommercials(), false);
  assert.deepEqual(await commercials.getCommercialBreak('ch-80s-cartoons', 1), []);

  for (const [name, seconds] of [['soda.mp4', 2], ['cereal.mkv', 3], ['toys.MP4', 1]]) {
    const r = spawnSync(config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=5', '-t', String(seconds), '-c:v', 'mpeg4', path.join(commercialsDir, name)]);
    assert.equal(r.status, 0, String(r.stderr));
  }
  fs.writeFileSync(path.join(commercialsDir, 'broken.mp4'), 'not a video');
  fs.writeFileSync(path.join(commercialsDir, 'notes.txt'), 'not a video either');

  // The folder is re-read every five minutes; move the clock past that
  const realNow = Date.now;
  Date.now = () => realNow() + 6 * 60 * 1000;
  try {
    assert.equal(commercials.hasCommercials(), true);
    const first = await commercials.getCommercialBreak('ch-80s-cartoons', 1);
    assert.deepEqual(first.map((f) => path.basename(f.path)).sort(), ['cereal.mkv', 'soda.mp4', 'toys.MP4'], 'only files that are really video');
    for (const f of first) assert.ok(f.duration > 0.5 && f.duration < 4, `${f.path}: ${f.duration}`);
    // The same channel and moment gets the same break; another channel another order
    assert.deepEqual(await commercials.getCommercialBreak('ch-80s-cartoons', 1), first);
    const orders = new Set();
    for (let seed = 0; seed < 12; seed++) orders.add((await commercials.getCommercialBreak('ch-80s-cartoons', seed)).map((f) => path.basename(f.path)).join());
    assert.ok(orders.size > 1, 'breaks vary');
  } finally {
    Date.now = realNow;
  }
});

// --- the default database ------------------------------------------------------------------

test('a new database starts with the built-in grid and sane settings', () => {
  const saved = { ...process.env };
  delete process.env.DEVICE_NAME;
  delete process.env.STREAM_QUALITY;
  process.env.TUNER_COUNT = 'lots';
  try {
    const schema = require('../src/db/schema').getDefaultSchema();
    assert.deepEqual(schema.settings, { remoteApiUrl: '', remoteApiUrlCustom: false, deviceName: 'SurfArr', streamQuality: '720p', tunerCount: 4 });
    assert.deepEqual(schema.reports, []);
    assert.equal(schema.lastSync, null);
    assert.ok(schema.channels.length >= 20, 'a grid to start from');
    const numbers = schema.channels.map((c) => c.channelNumber);
    assert.equal(new Set(numbers).size, numbers.length, 'no two channels share a number');
    assert.equal(new Set(schema.channels.map((c) => c.id)).size, schema.channels.length);
    process.env.TUNER_COUNT = '8';
    process.env.DEVICE_NAME = 'Den';
    assert.equal(require('../src/db/schema').getDefaultSchema().settings.tunerCount, 8);
    assert.equal(require('../src/db/schema').getDefaultSchema().settings.deviceName, 'Den');
  } finally {
    for (const k of ['DEVICE_NAME', 'STREAM_QUALITY', 'TUNER_COUNT']) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

// --- /api/debug ---------------------------------------------------------------------------

let server;
let base;
test.before(async () => {
  const app = express();
  app.use('/api/debug', require('../src/routes/debugRoute'));
  await new Promise((r) => {
    server = app.listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${server.address().port}/api/debug`;
});
test.after(async () => {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});
const get = async (url) => {
  const q = quiet();
  try {
    const res = await fetch(base + url);
    const text = await res.text();
    return { status: res.status, text, data: JSON.parse(text) };
  } finally {
    q.restore();
  }
};

test('debug/db sums the database up', async () => {
  const { data } = await get('/db');
  assert.equal(data.channelCount, 5);
  assert.equal(data.enabledChannels, 4);
  assert.equal(data.syncedChannels, 2);
  assert.equal(data.channelsWithDuration, 1);
  assert.equal(data.deadVideos, 1);
  assert.equal(data.reportCount, 1);
  assert.equal(data.lastSync, '2026-01-01T03:00:00.000Z');
  assert.equal(data.startEpochDate, '2024-01-01T00:00:00.000Z');
});

test('debug/stream explains why a channel would not play', async () => {
  const ok = await get('/stream/ch-80s-cartoons');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.videos, { total: 3, playable: 1, dead: 1, withoutDuration: 1 });
  assert.equal(ok.data.queueLength > 0, true);
  assert.match(ok.data.streamUrl, /\/stream\/ch-80s-cartoons$/);
  assert.ok(!ok.data.issues.some((i) => /No cached videos|No playable/.test(i)));

  const empty = await get('/stream/ch-empty');
  assert.ok(empty.data.issues.includes('Channel is disabled'));
  assert.ok(empty.data.issues.some((i) => /No cached videos/.test(i)));
  assert.equal(empty.data.ready, false);

  const live = await get('/stream/ch-live-x');
  assert.ok(live.data.issues.some((i) => /offline at last check/.test(i)));
  assert.equal(live.data.live.videoId, 'lllllllllll');

  assert.equal((await get('/stream/ch-nope')).status, 404);
});

test('debug/stream knows an IPTV channel from a YouTube live one, and keeps its address to itself', async () => {
  const one = await get('/stream/ch-iptv-tv-one');
  assert.deepEqual(one.data.iptv, { source: 'tv', streams: 2, profile: 'proxy' });
  assert.equal(one.data.live, undefined);
  assert.ok(!one.data.issues.some((i) => /no stream ID|run a sync/i.test(i)), 'it used to be told to "run a sync" for a stream ID it never has');
  assert.ok(!one.text.includes('SECRETTOKEN'), 'the provider login is not in the answer');
  const none = await get('/stream/ch-iptv-tv-none');
  assert.ok(none.data.issues.some((i) => /no stream address/.test(i)));
});

test('debug/resolve only takes a YouTube id', async () => {
  for (const id of ['short', 'ia:item', 'aaaaaaaaaa!', 'twelve-chars']) {
    const r = await get(`/resolve/${encodeURIComponent(id)}`);
    assert.equal(r.status, 400, id);
  }
});

test('an archive.org address with a stray % in it is read as typed, not thrown on', () => {
  const archive = require('../src/content/archive');
  assert.equal(archive.parseArchiveUrl('https://archive.org/details/100%real'), '100%real');
  assert.equal(archive.parseArchiveUrl('https://archive.org/details/Item%20Name'), 'Item Name');
});

// --- files that live in two places ----------------------------------------------------------

test('the content rules are the same file in the server and in the API', () => {
  const root = path.join(__dirname, '../..');
  for (const f of ['content/contentFilter.js', 'content/mediaSource.js']) {
    const a = fs.readFileSync(path.join(root, 'server/src', f), 'utf8');
    const b = fs.readFileSync(path.join(root, 'api-server/src', f), 'utf8');
    assert.equal(a, b, `${f} differs between server/src and api-server/src. They decide what airs; change both.`);
  }
});

// The version is shown in Settings, in /api/status and in the image labels. A
// stray character typed into package.json went out as part of it.
test('the version number is a plain x.y.z, the same for the server and the dashboard', () => {
  const read = (p) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8')).version;
  const server = read('server/package.json');
  assert.match(server, /^\d+\.\d+\.\d+$/);
  assert.equal(read('client/package.json'), server);
});

test('a file name can never lead out of its folder', () => {
  const { inside } = require('../src/pathInside');
  const root = path.resolve('/srv/plugins');
  assert.equal(inside('/srv/plugins', 'my-x.json'), path.join(root, 'my-x.json'));
  assert.equal(inside('/srv/plugins/', 'sub/list.yaml'), path.join(root, 'sub', 'list.yaml'));
  for (const name of ['../x.json', '..', '.', '', 'a/../../x', '/etc/passwd', path.resolve('/etc/passwd'), '../plugins-other/x.json']) {
    assert.equal(inside('/srv/plugins', name), null, JSON.stringify(name));
  }
});

// The release page's description is cut out of CHANGELOG.md by version. With
// everything left under "Unreleased", releases went out saying nothing.
test('the changelog has a section for the version being released', (t) => {
  const file = path.join(__dirname, '..', '..', 'CHANGELOG.md');
  if (!fs.existsSync(file)) return t.skip('no changelog in this repo');
  const { version } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const at = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  assert.notEqual(at, -1, `CHANGELOG.md has no "## [${version}]" section: move what is under Unreleased into one before tagging`);
  const end = lines.findIndex((l, i) => i > at && l.startsWith('## ['));
  const items = lines.slice(at + 1, end === -1 ? undefined : end).filter((l) => l.startsWith('- '));
  assert.ok(items.length > 0, `the ${version} section is empty`);
  return undefined;
});

// The Docker images install the server's and the API's npm packages once, on
// the machine doing the build, and use them for both amd64 and arm64 (npm
// under emulation could hang for hours). That only holds while none of them
// has native code or is made for one platform.
test('the production npm packages are plain JavaScript, the same on every platform', () => {
  for (const dir of ['server', 'api-server']) {
    const file = path.join(__dirname, '..', '..', dir, 'package-lock.json');
    if (!fs.existsSync(file)) continue;
    const packages = JSON.parse(fs.readFileSync(file, 'utf8')).packages || {};
    const native = Object.entries(packages)
      .filter(([name, p]) => name && !p.dev && (p.hasInstallScript || p.gypfile || p.os || p.cpu))
      .map(([name]) => name);
    assert.deepEqual(native, [], `${dir}: these need building for each platform, so the Dockerfile has to install them per platform again`);
  }
});
