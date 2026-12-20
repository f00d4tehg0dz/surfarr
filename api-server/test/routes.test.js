'use strict';

// The public API, stood up the way index.js does it, over a pretend database.

const test = require('node:test');
const assert = require('node:assert/strict');

// Far above what the tests send, so the limits (tested in limits.test.js) stay out of the way
process.env.RATE_LIMIT_MAX_REQUESTS = '100000';
process.env.SLOW_DOWN_AFTER = '100000';
process.env.LOG_LEVEL = 'error';
delete process.env.NODE_ENV;
delete process.env.CHANNEL_GRID_MODE;

const db = require('./fakeMongo').install();
const maintenance = require('../src/jobs/maintenance');
const registry = require('../src/channels/disabled');
const { clampLimit, DEFAULT_LIMIT, MAX_LIMIT } = require('../src/content/sample');
const { createApp } = require('../src/app');

// What "YouTube" says about a video when the API goes to look
const verdicts = new Map();
const checked = [];
const realCheck = maintenance.checkVideo;
maintenance.checkVideo = async (id) => {
  checked.push(id);
  return verdicts.get(id) || 'ok';
};

let server;
let base;
test.before(async () => {
  await new Promise((r) => {
    server = createApp().listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  maintenance.checkVideo = realCheck;
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});

const call = async (url, init) => {
  const res = await fetch(base + url, init);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, text, data };
};

// A grid channel that is on the air in the built-in lineup
const [DECADE, CATEGORY] = (() => {
  for (const d of registry.DECADES) for (const c of registry.CATEGORIES) if (!registry.isDisabled(d, c)) return [d, c];
  throw new Error('no enabled channel');
})();
const q = `decade=${encodeURIComponent(DECADE)}&category=${encodeURIComponent(CATEGORY)}`;
const video = (id, extra = {}) => ({ id, title: `Video ${id}`, description: 'd', duration: 1500, thumbnailUrl: '', decade: DECADE, category: CATEGORY, playlistId: 'PLaaaaaaaaaaaaaaaa', showName: 'Show A', standaloneChannel: '', isDead: false, excluded: false, uploader: 'someone', deadReason: '', lastVerified: new Date('2026-01-01'), ...extra });

test.beforeEach(() => {
  db.Video.docs = [
    video('aaaaaaaaaaa'), video('bbbbbbbbbbb', { showName: 'Show B', playlistId: 'PLbbbbbbbbbbbbbbbb' }),
    video('deaddeaddea', { isDead: true }), video('excludedvid', { excluded: true, excludedReason: 'spam' }),
    video('otherchanne', { category: registry.CATEGORIES.find((c) => c !== CATEGORY), playlistId: 'PLotherotherother' }),
  ];
  db.PluginVideo.docs = [];
  db.PluginChannel.docs = [];
  db.LiveChannel.docs = [];
  db.Playlist.docs = [];
  verdicts.clear();
  checked.length = 0;
});

test('health: quick, and honest about the database', async () => {
  const h = await call('/health');
  assert.equal(h.status, 200);
  assert.equal(h.data.status, 'ok');
  const deep = await call('/health/deep');
  assert.equal(deep.status, 503, 'no database is connected in the tests');
  assert.equal(deep.data.status, 'degraded');
  assert.equal(deep.data.db, 'disconnected');
});

test('every answer carries the security headers, and any site may read the API', async () => {
  const r = await call('/health', { headers: { Origin: 'https://someone-elses-surfarr.example' } });
  assert.equal(r.headers.get('access-control-allow-origin'), '*', 'open on purpose: every SurfArr install and the landing page read from here');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  const pre = await call('/videos/aaaaaaaaaaa/dead', { method: 'OPTIONS', headers: { Origin: 'https://x.example', 'Access-Control-Request-Method': 'PATCH' } });
  assert.match(pre.headers.get('access-control-allow-methods'), /PATCH/);
});

test('what is not there is a JSON 404; what is not JSON is a JSON 400, without a stack trace', async () => {
  const missing = await call('/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.data.error, 'Not Found');
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await call('/videos', { method })).status, 404, method);

  const bad = await call('/nope', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"oops": ' });
  assert.equal(bad.status, 400);
  assert.ok(bad.data.error);
  assert.equal(bad.data.stack, undefined, 'NODE_ENV is not set here, and that must not mean "show the stack"');
  const big = await call('/nope', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ x: 'y'.repeat(20000) }) });
  assert.equal(big.status, 413);
  assert.equal(big.data.stack, undefined);
});

test('a stack trace is only sent when NODE_ENV says development', () => {
  const { globalErrorHandler } = require('../src/middleware/errorHandler');
  const run = (env, err) => {
    const saved = process.env.NODE_ENV;
    if (env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = env;
    const out = {};
    try {
      globalErrorHandler(err, { path: '/x', ip: '::1' }, { status(c) { out.status = c; return this; }, json(b) { out.body = b; return this; } }, () => {});
    } finally {
      if (saved === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = saved;
    }
    return out;
  };
  const saved = console._stderr;
  for (const env of [undefined, 'production', 'staging', '']) {
    const out = run(env, new Error('mongo://user:hunter2@db exploded'));
    assert.deepEqual(out, { status: 500, body: { error: 'Internal Server Error' } }, String(env));
  }
  const dev = run('development', new Error('boom'));
  assert.equal(dev.body.error, 'Internal Server Error');
  assert.match(dev.body.stack, /boom/);
  assert.deepEqual(run(undefined, Object.assign(new Error('Too long'), { status: 414 })), { status: 414, body: { error: 'Too long' } });
  assert.equal(saved, console._stderr);
});

test('GET /videos needs a real decade and category, and hides what should not air', async () => {
  assert.equal((await call('/videos')).status, 400);
  assert.equal((await call(`/videos?decade=${DECADE}`)).status, 400);
  assert.equal((await call(`/videos?decade=1890s&category=${encodeURIComponent(CATEGORY)}`)).status, 400);
  assert.equal((await call(`/videos?decade[$ne]=x&category=${encodeURIComponent(CATEGORY)}`)).status, 400, 'no query operators from the address bar');

  const r = await call(`/videos?${q}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.map((v) => v.id).sort(), ['aaaaaaaaaaa', 'bbbbbbbbbbb'], 'no dead, excluded or other-channel videos');
  assert.deepEqual(Object.keys(r.data[0]).sort(), ['duration', 'id', 'isDead', 'lastVerified', 'playlistId', 'showName', 'thumbnailUrl', 'title']);
  const withDead = await call(`/videos?${q}&includeDeadVideos=true`);
  assert.deepEqual(withDead.data.map((v) => v.id).sort(), ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'deaddeaddea'], 'excluded never comes back');
  assert.equal((await call(`/videos?${q}&limit=1`)).data.length, 1);
  assert.equal((await call(`/videos?${q}&limit=-5`)).data.length, 2, 'a silly limit is the default, not an error');

  const slim = await call(`/videos/slim?${q}`);
  assert.deepEqual(slim.data.map((v) => Object.keys(v).sort()), [['duration', 'id'], ['duration', 'id']]);
});

test('clampLimit keeps ?limit= between 1 and the ceiling', () => {
  assert.equal(clampLimit(undefined), DEFAULT_LIMIT);
  assert.equal(clampLimit('25'), 25);
  assert.equal(clampLimit('999999'), MAX_LIMIT);
  for (const junk of ['0', '-3', 'abc', '', null, {}]) assert.equal(clampLimit(junk), DEFAULT_LIMIT, JSON.stringify(junk));
  assert.equal(clampLimit('50', 500, 500), 50);
  assert.equal(clampLimit('5000', 500, 500), 500);
  assert.equal(clampLimit(undefined, 500, 500), 500);
});

test('a channel that is off in the lineup serves no videos', async () => {
  const [n] = [...registry.DISABLED_CHANNELS];
  if (!n) return;
  const decade = registry.DECADES[Math.floor((n - 1) / 13)];
  const category = registry.CATEGORIES[(n - 1) % 13];
  db.Video.docs.push(video('offchannel1', { decade, category }));
  const off = `decade=${encodeURIComponent(decade)}&category=${encodeURIComponent(category)}`;
  assert.deepEqual((await call(`/videos?${off}`)).data, []);
  assert.deepEqual((await call(`/videos/slim?${off}`)).data, []);
});

test('standalone channels read their own videos, or a plugin of the same name', async () => {
  const s = registry.STANDALONE_CHANNELS[0];
  db.Video.docs.push(video('standalone1', { standaloneChannel: s.slug }), video('standalone2', { standaloneChannel: s.slug, isDead: true }));
  for (const id of [s.slug, s.id]) {
    const r = await call(`/videos/channel/${id}`);
    assert.deepEqual(r.data.map((v) => v.id), ['standalone1'], id);
  }
  assert.deepEqual((await call(`/videos/channel/${s.slug}/slim`)).data, [{ id: 'standalone1', duration: 1500 }]);
  assert.equal((await call(`/videos/channel/${s.slug}?includeDeadVideos=true`)).data.length, 2);
  // Nothing curated under that name: a plugin channel's videos
  db.PluginVideo.docs = [{ id: 'pluginvid01', pluginId: 'some-plugin', title: 'P', duration: 900, isDead: false, excluded: false }];
  assert.deepEqual((await call('/videos/channel/some-plugin/slim')).data, [{ id: 'pluginvid01', duration: 900 }]);
  assert.deepEqual((await call('/videos/channel/nothing-here')).data, []);
});

test('stats count what is alive, dead and excluded per channel on the air', async () => {
  db.Video.aggregateResult = [{ _id: { decade: DECADE, category: CATEGORY }, total: 10, alive: 6, excluded: 3 }];
  assert.deepEqual((await call('/videos/stats')).data, [{ decade: DECADE, category: CATEGORY, total: 10, alive: 6, excluded: 3, dead: 1 }]);
  assert.deepEqual((await call('/videos/decades')).data, [DECADE]);
});

// --- reporting a video as dead -------------------------------------------------------------

const dead = (id) => call(`/videos/${encodeURIComponent(id)}/dead`, { method: 'PATCH' });

test('a dead report is checked at the source: a video that still plays stays on the air', async () => {
  const r = await dead('aaaaaaaaaaa');
  assert.equal(r.status, 200);
  assert.equal(r.data.isDead, false);
  assert.match(r.data.message, /still available/);
  assert.deepEqual(checked, ['aaaaaaaaaaa']);
  assert.equal(db.Video.docs[0].isDead, false, 'anyone on the internet can call this; their word alone is not enough');
  assert.ok(db.Video.docs[0].lastVerified > new Date('2026-06-01'), 'and it counts as freshly checked');
});

test('a dead report for a video that is really gone takes it off, wherever it is listed', async () => {
  db.PluginVideo.docs = [{ id: 'aaaaaaaaaaa', pluginId: 'p', isDead: false }];
  verdicts.set('aaaaaaaaaaa', 'dead:private video');
  const r = await dead('aaaaaaaaaaa');
  assert.deepEqual(r.data, { ok: true, videoId: 'aaaaaaaaaaa', isDead: true, reason: 'private video' });
  assert.equal(db.Video.docs[0].isDead, true);
  assert.equal(db.Video.docs[0].deadReason, 'private video');
  assert.equal(db.PluginVideo.docs[0].isDead, true);
  assert.deepEqual((await call(`/videos?${q}`)).data.map((v) => v.id), ['bbbbbbbbbbb']);
});

test('a dead report that cannot be checked changes nothing', async () => {
  verdicts.set('aaaaaaaaaaa', 'unknown:yt-dlp bot check');
  const r = await dead('aaaaaaaaaaa');
  assert.equal(r.data.isDead, false);
  assert.match(r.data.message, /could not be checked/);
  assert.equal(db.Video.docs[0].isDead, false);
  assert.deepEqual(db.Video.docs[0].lastVerified, new Date('2026-01-01'), 'not counted as verified either');
});

test('dead reports: unknown videos, bad ids, plugin-only videos, and ones already dead', async () => {
  assert.equal((await dead('zzzzzzzzzzz')).status, 404);
  for (const id of ['aaaaaaaaaa!', 'iptv:whatever']) assert.equal((await dead(id)).status, 400, id);
  assert.deepEqual(checked, [], 'none of those went out to YouTube');

  const already = await dead('deaddeaddea');
  assert.deepEqual(already.data, { ok: true, videoId: 'deaddeaddea', isDead: true });
  assert.deepEqual(checked, [], 'no need to ask again');

  db.PluginVideo.docs = [{ id: 'pluginonly1', pluginId: 'p', isDead: false }];
  verdicts.set('pluginonly1', 'dead:unavailable (removed or does not exist)');
  assert.equal((await dead('pluginonly1')).data.isDead, true, 'a video only a plugin channel has can be reported too');
  assert.equal(db.PluginVideo.docs[0].isDead, true);

  db.Video.docs.push(video('ia:some.item/Episode 1.mp4'));
  verdicts.set('ia:some.item/Episode 1.mp4', 'dead:removed from the Internet Archive');
  assert.equal((await dead('ia:some.item/Episode 1.mp4')).data.isDead, true);
});

// --- playlists, plugins, live, config ---------------------------------------------------------

test('playlists: listed by decade and show, filtered, and never by a query operator', async () => {
  db.Playlist.docs = [
    { playlistId: 'PLbbbbbbbbbbbbbbbb', showName: 'Zed', decade: '90s', category: 'Cartoons', videoCount: 3, lastImported: null, secret: 'x' },
    { playlistId: 'PLaaaaaaaaaaaaaaaa', showName: 'Alpha', decade: '90s', category: 'Sitcoms', videoCount: 5, lastImported: null },
    { playlistId: 'PLcccccccccccccccc', showName: 'Mid', decade: '80s', category: 'Cartoons', videoCount: 1, lastImported: null },
  ];
  const all = await call('/playlists');
  assert.deepEqual(all.data.map((p) => p.showName), ['Mid', 'Alpha', 'Zed']);
  assert.equal(all.data[0].secret, undefined);
  assert.deepEqual((await call('/playlists?decade=90s&category=Cartoons')).data.map((p) => p.showName), ['Zed']);
  assert.equal((await call('/playlists?decade[$ne]=90s')).data.length, 3, 'an object in the query is ignored, not run');

  assert.deepEqual((await call('/playlists/PLaaaaaaaaaaaaaaaa/videos')).data.map((v) => v.id), ['aaaaaaaaaaa'], 'alive, not excluded');
  assert.equal((await call('/playlists/PLzzzzzzzzzzzzzzzz/videos')).status, 404);
  for (const id of ['short', 'has spaces in it!!', 'x'.repeat(60)]) assert.equal((await call(`/playlists/${encodeURIComponent(id)}/videos`)).status, 400, id);
});

test('plugin channels and their videos', async () => {
  db.PluginChannel.docs = [
    { pluginId: 'beta', name: 'Beta', description: '', channelNumber: 111, author: 'a', tags: [], icon: '', enabled: false, settings: {}, videoCount: 0, lastImported: null },
    { pluginId: 'alpha', name: 'Alpha', description: '', channelNumber: 110, author: 'a', tags: [], icon: '', enabled: true, settings: {}, videoCount: 2, lastImported: null },
  ];
  db.PluginVideo.docs = [
    { id: 'p1', pluginId: 'alpha', title: 'One', duration: 100, isDead: false, excluded: false },
    { id: 'p2', pluginId: 'alpha', title: 'Two', duration: 200, isDead: true, excluded: false },
    { id: 'p3', pluginId: 'alpha', title: 'Three', duration: 300, isDead: false, excluded: true },
    { id: 'p4', pluginId: 'beta', title: 'Four', duration: 400, isDead: false, excluded: false },
  ];
  assert.deepEqual((await call('/plugins')).data.map((p) => p.pluginId), ['alpha', 'beta'], 'by channel number');
  assert.deepEqual((await call('/plugins?enabled=true')).data.map((p) => p.pluginId), ['alpha']);
  assert.deepEqual((await call('/plugins?enabled=false')).data.map((p) => p.pluginId), ['beta']);
  assert.equal((await call('/plugins/alpha')).data.name, 'Alpha');
  assert.equal((await call('/plugins/nope')).status, 404);
  assert.deepEqual((await call('/plugins/alpha/videos')).data.map((v) => v.id), ['p1']);
  assert.deepEqual((await call('/plugins/alpha/videos?includeDeadVideos=true')).data.map((v) => v.id), ['p1', 'p2']);
  assert.deepEqual((await call('/plugins/alpha/videos?includeDeadVideos=true&limit=1')).data.map((v) => v.id), ['p1']);
  assert.equal((await call('/plugins/alpha/videos?includeDeadVideos=true&limit=0')).data.length, 2);
  assert.deepEqual((await call('/plugins/alpha/videos/slim')).data, [{ id: 'p1', duration: 100 }]);
  assert.deepEqual((await call('/plugins/nope/videos')).data, []);
});

test('live channels: only the enabled ones unless asked, found with or without the prefix', async () => {
  db.LiveChannel.docs = [
    { slug: 'news', name: 'News', videoId: 'nnnnnnnnnnn', channelNumber: 201, enabled: true, isOnline: true, youtubeChannel: 'https://www.youtube.com/@news', tags: ['news'] },
    { slug: 'gone', name: 'Gone', videoId: 'ggggggggggg', channelNumber: 200, enabled: false, isOnline: false },
  ];
  const on = await call('/live');
  assert.deepEqual(on.data.map((l) => l.id), ['ch-live-news']);
  assert.equal(on.data[0].url, 'https://www.youtube.com/live/nnnnnnnnnnn', 'the address is worked out when none is stored');
  assert.equal(on.data[0].isLive, true);
  assert.equal(on.data[0].category, 'Live');
  assert.deepEqual((await call('/live?all=true')).data.map((l) => l.slug), ['gone', 'news']);
  assert.equal((await call('/live/news')).data.name, 'News');
  assert.equal((await call('/live/ch-live-news')).data.name, 'News');
  assert.equal((await call('/live/nope')).status, 404);
});

test('config: the whole lineup in one answer', async () => {
  db.PluginChannel.docs = [{ pluginId: 'alpha', name: 'Alpha', description: 'd', channelNumber: 110, enabled: true }, { pluginId: 'off', name: 'Off', channelNumber: 111, enabled: false }];
  db.LiveChannel.docs = [{ slug: 'news', name: 'News', videoId: 'nnnnnnnnnnn', channelNumber: 201, enabled: true }, { slug: 'gone', name: 'Gone', videoId: 'ggggggggggg', channelNumber: 200, enabled: false }];
  const { data } = await call('/config');
  assert.equal(data.startEpoch, 1704067200000, 'every install shares this clock, so it must never change');
  assert.deepEqual(data.decades, registry.DECADES);
  assert.deepEqual(data.categories, registry.CATEGORIES);
  assert.ok(data.channelGrid.length > 20);
  assert.deepEqual(data.pluginChannels, [{ id: 'alpha', name: 'Alpha', description: 'd', channelNumber: 110, isPlugin: true }]);
  assert.deepEqual(data.liveChannels.map((l) => [l.id, l.isOnline, l.isLive]), [['ch-live-news', true, true]]);
  const maint = await call('/maintenance');
  assert.deepEqual(maint.data, { running: false, lastRun: null });
});
