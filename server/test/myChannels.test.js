'use strict';

// "My channels": a channel made in the dashboard from pasted links. What is
// accepted, what is written to the plugins folder, and that the result loads
// and plays like any other plugin.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { stubDb, tmpDir, quiet } = require('./helpers');

const dir = tmpDir();
process.env.PLUGINS_DIR = dir;
process.env.REMOTE_API_URL = '';

const db = stubDb({ channels: [{ id: 'ch-90s-cartoons', channelNumber: 12, name: '90s Cartoons' }], remoteConfig: null });
const dailySync = require('../src/jobs/dailySync');
const synced = [];
const realSyncChannel = dailySync.syncChannel;
dailySync.syncChannel = async (id) => {
  synced.push(id);
  return { count: 0, source: 'test' };
};
const my = require('../src/channels/myChannels');
const { loadPlugins, parseYamlFile } = require('../src/plugins/pluginLoader');

let server;
let base;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/mychannels', require('../src/routes/myChannelsRoute'));
  await new Promise((r) => {
    server = app.listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${server.address().port}/api/mychannels`;
});
test.after(async () => {
  dailySync.syncChannel = realSyncChannel;
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});

const call = async (method, url, body) => {
  const q = quiet();
  try {
    const res = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  } finally {
    q.restore();
  }
};
const here = () => fs.readdirSync(dir).sort();
// The write limit (20 a minute) is for people, not for this file
const { pluginWriteLimiter } = require('../src/middleware/rateLimits');
test.beforeEach(() => {
  for (const key of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) pluginWriteLimiter.resetKey(key);
});
const PL = 'PLabcdefghijklmnopqrstuvwxyz012345';

// --- reading a pasted link ------------------------------------------------------------

test('links: every way a YouTube playlist or video gets pasted', () => {
  const playlist = { kind: 'playlist', url: `https://www.youtube.com/playlist?list=${PL}` };
  for (const raw of [
    `https://www.youtube.com/playlist?list=${PL}`,
    `https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=${PL}&index=3`,
    `https://youtu.be/dQw4w9WgXcQ?list=${PL}`,
    `http://m.youtube.com/playlist?list=${PL}&si=tracking`,
    `https://www.youtube.com/show/VL${PL}?sbp=abc`,
    `  https://youtube.com/playlist?list=${PL}  `,
  ]) assert.deepEqual(my.readSource(raw), playlist, raw);
  const video = { kind: 'video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' };
  for (const raw of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s',
    'https://youtu.be/dQw4w9WgXcQ?si=abc',
    'https://www.youtube.com/live/dQw4w9WgXcQ',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/embed/dQw4w9WgXcQ',
  ]) assert.deepEqual(my.readSource(raw), video, raw);
});

test('links: archive.org items, collections and searches', () => {
  assert.deepEqual(my.readSource('https://archive.org/details/public-access-tv'), { kind: 'archive', url: 'https://archive.org/details/public-access-tv' });
  assert.equal(my.readSource('http://www.archive.org/details/some_item/').kind, 'archive');
  assert.equal(my.readSource('https://archive.org/search?query=collection%3Aclassic_tv').kind, 'archive');
});

test('links: a YouTube channel page means everything it has uploaded', () => {
  const page = (path) => ({ kind: 'channel', url: `https://www.youtube.com/${path}/videos` });
  assert.deepEqual(my.readSource('https://www.youtube.com/@RetroCommercials'), page('@RetroCommercials'));
  assert.deepEqual(my.readSource('https://youtube.com/@retro.tv_80s/featured?si=x'), page('@retro.tv_80s'));
  assert.deepEqual(my.readSource('https://www.youtube.com/@RetroCommercials/videos'), page('@RetroCommercials'));
  assert.deepEqual(my.readSource('https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv'), page('channel/UCabcdefghijklmnopqrstuv'));
  assert.deepEqual(my.readSource('https://www.youtube.com/c/SomeName/playlists'), page('c/SomeName'));
  assert.deepEqual(my.readSource('https://www.youtube.com/user/oldname'), page('user/oldname'));
  // A playlist or a video on a channel's address is still the playlist or the video
  assert.equal(my.readSource(`https://www.youtube.com/@RetroCommercials?list=${PL}`).kind, 'playlist');
  assert.equal(my.readSource('https://www.youtube.com/channel/UCshort'), null);
});

test('links: what is not one', () => {
  for (const raw of [
    '', 'not a link', 'youtube.com/playlist?list=PLabc', 'ftp://youtube.com/watch?v=dQw4w9WgXcQ', 'javascript:alert(1)',
    'https://www.youtube.com/', 'https://www.youtube.com/watch?v=short', 'https://www.youtube.com/@x', 'https://www.youtube.com/feed/subscriptions', 'https://youtu.be/@somechannel',
    'https://vimeo.com/12345', 'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ', 'https://evil.example/?u=https://youtu.be/dQw4w9WgXcQ',
    'https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://archive.org/', 'https://archive.org/about/',
    'file:///etc/passwd', 'http://192.168.1.1/playlist?list=PLabcdefghijk', null, undefined, 42,
  ]) assert.equal(my.readSource(raw), null, String(raw));
});

// --- checking the form ------------------------------------------------------------------

const good = (over = {}) => ({ name: 'Saturday Night', channelNumber: 300, sources: [{ name: 'Doug', url: `https://www.youtube.com/playlist?list=${PL}` }], ...over });

test('a good channel comes back tidied up', () => {
  const r = my.validate(good({
    name: '  Saturday   Night ',
    channelNumber: '301',
    category: 'music videos',
    sources: [
      { name: ' Doug\n', url: `https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=${PL}` },
      `https://youtu.be/dQw4w9WgXcQ`,
      { name: 'again', url: `https://www.youtube.com/playlist?list=${PL}` },
      { name: '# sneaky https://evil.example/x - ', url: 'https://archive.org/details/public-access-tv' },
    ],
  }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.channel, {
    name: 'Saturday Night',
    channelNumber: 301,
    category: 'Music Videos',
    shuffle: true,
    sources: [
      { name: 'Doug', url: `https://www.youtube.com/playlist?list=${PL}`, kind: 'playlist' },
      { name: '', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', kind: 'video' },
      { name: 'sneaky', url: 'https://archive.org/details/public-access-tv', kind: 'archive' },
    ],
    commercials: [],
    bumpers: [],
  }, 'the same playlist twice is one source');
  assert.equal(my.validate(good({ shuffle: false })).channel.shuffle, false);
  assert.equal(my.validate(good()).channel.category, null);
});

test('what the form refuses, and why', () => {
  const refuse = (body, re, others) => {
    const r = my.validate(body, others);
    assert.equal(r.ok, false, JSON.stringify(body).slice(0, 80));
    assert.match(r.error, re);
  };
  for (const body of [null, 'x', [], 5]) refuse(body, /JSON object/);
  refuse(good({ name: undefined }), /Give the channel a name/);
  refuse(good({ name: ['a'] }), /Give the channel a name/);
  refuse(good({ name: '   ' }), /1 to 60 characters/);
  refuse(good({ name: 'x'.repeat(61) }), /1 to 60 characters/);
  refuse(good({ name: '<b>TV</b>' }), /plain text/);
  refuse(good({ name: '!!!' }), /at least one letter or number/);
  for (const n of [94, 0, -5, 10000, 300.5, '12a', null, undefined, {}, NaN]) refuse(good({ channelNumber: n }), /whole number from 95 to 9999/);
  refuse(good({ category: 'Infomercials' }), /Unknown channel type "Infomercials"/);
  refuse(good({ sources: [] }), /at least one/);
  refuse(good({ sources: 'https://youtu.be/dQw4w9WgXcQ' }), /at least one/);
  refuse(good({ sources: Array.from({ length: 201 }, () => `https://www.youtube.com/playlist?list=${PL}`) }), /up to 200 links/);
  refuse(good({ sources: [{ url: `https://www.youtube.com/playlist?list=${PL}` }, { url: 'https://vimeo.com/1' }] }), /Link 2 is not .*vimeo\.com\/1/);
  refuse(good({ sources: [{ name: 'no url' }] }), /Link 1 is not/);
  refuse(good({ commercials: 'https://youtu.be/dQw4w9WgXcQ' }), /Send the commercials as a list/);
  refuse(good({ bumpers: ['https://vimeo.com/9'] }), /Bumper link 1 is not/);
  refuse(good({ commercials: Array.from({ length: 51 }, (_, i) => `https://youtu.be/aaaaaaaaa${String(i).padStart(2, '0')}`) }), /commercials list can have up to 50/);
  // Against the rest of the lineup
  const others = [{ channelNumber: 300, name: 'Fox Kids' }, { channelNumber: 12, name: '' }, { channelNumber: 310, name: 'Saturday-night!' }];
  refuse(good({ name: 'Sunday Night' }), /Channel 300 is already Fox Kids/, others);
  refuse(good({ channelNumber: 305 }), /already a channel called "Saturday Night"/, others);
  assert.equal(my.validate(good({ channelNumber: 305, name: 'Sunday Night' }), others).ok, true);
});

test('the two files are an ordinary plugin the loader reads back exactly', () => {
  const { channel } = my.validate(good({
    name: "Adrian's Late Night",
    category: 'Talk TV',
    shuffle: false,
    sources: [{ name: '1994 - Late Show', url: `https://www.youtube.com/playlist?list=${PL}` }, { url: 'https://archive.org/details/public-access-tv' }],
  }));
  const files = my.toFiles(channel);
  assert.equal(files.base, 'my-adrian-s-late-night');
  assert.deepEqual(JSON.parse(files.json), {
    name: "Adrian's Late Night", channelNumber: 300, yamlFile: 'my-adrian-s-late-night.yaml', category: 'Talk TV', custom: true, settings: { shuffle: false },
  });
  const tmp = tmpDir();
  fs.writeFileSync(path.join(tmp, 'x.yaml'), files.yaml);
  assert.deepEqual(parseYamlFile(path.join(tmp, 'x.yaml')), [
    { showName: 'Late Show', url: `https://www.youtube.com/playlist?list=${PL}` },
    { showName: "Adrian's Late Night", url: 'https://archive.org/details/public-access-tv' },
  ], 'a source with no name of its own takes the channel name');
});

test('commercials and bumpers get a list each, named in the config', () => {
  const { channel } = my.validate(good({
    commercials: [{ name: '80s ads', url: `https://www.youtube.com/playlist?list=${PL}` }, 'https://www.youtube.com/@RetroCommercials'],
    bumpers: ['https://youtu.be/dQw4w9WgXcQ'],
  }));
  const files = my.toFiles(channel);
  const config = JSON.parse(files.json);
  assert.deepEqual([config.commercials, config.bumpers], [['my-saturday-night-commercials.yaml'], ['my-saturday-night-bumpers.yaml']]);
  assert.deepEqual(Object.keys(files.extra).sort(), ['my-saturday-night-bumpers.yaml', 'my-saturday-night-commercials.yaml']);
  assert.deepEqual(files.stale, []);
  const tmp = tmpDir();
  fs.writeFileSync(path.join(tmp, 'c.yaml'), files.extra['my-saturday-night-commercials.yaml']);
  assert.deepEqual(parseYamlFile(path.join(tmp, 'c.yaml')), [
    { showName: '80s ads', url: `https://www.youtube.com/playlist?list=${PL}` },
    { showName: 'Commercials', url: 'https://www.youtube.com/@RetroCommercials/videos' },
  ]);
  // Without any, the config names none and old list files are cleared away
  const plain = my.toFiles(my.validate(good()).channel);
  assert.equal('commercials' in JSON.parse(plain.json) || 'bumpers' in JSON.parse(plain.json), false);
  assert.deepEqual(plain.stale, ['my-saturday-night-commercials.yaml', 'my-saturday-night-bumpers.yaml']);
});

test('what was added to the config by hand survives a save from the dashboard', () => {
  const previous = {
    name: 'Old Name', channelNumber: 123, yamlFile: 'my-saturday-night.yaml', custom: true, category: 'Movies',
    description: 'typed by hand', enabled: false,
    settings: { shuffle: true, includeCommercials: false },
    commercials: ['my-saturday-night-commercials.yaml', 'my-own-ads.yaml'],
    breaks: [{ type: 'bumpers', yamlFiles: ['idents.yaml'] }],
  };
  const config = JSON.parse(my.toFiles(my.validate(good({ shuffle: false })).channel, 'my-saturday-night', previous).json);
  assert.deepEqual(config, {
    name: 'Saturday Night', channelNumber: 300, yamlFile: 'my-saturday-night.yaml', custom: true,
    settings: { shuffle: false, includeCommercials: false },
    description: 'typed by hand', enabled: false,
    commercials: ['my-own-ads.yaml'],
    breaks: [{ type: 'bumpers', yamlFiles: ['idents.yaml'] }],
  }, 'the form\'s own fields are rewritten (the type was cleared), the rest is kept');
});

test('checking links: how many videos, and how many the channel type keeps', async () => {
  const links = my.readLinks([{ name: 'Doug', url: `https://www.youtube.com/playlist?list=${PL}` }, 'https://youtu.be/dQw4w9WgXcQ', 'https://archive.org/details/gone'], 'Link', 30, 'x').list;
  const asked = [];
  let running = 0;
  let most = 0;
  const deps = {
    list: async (url, showName) => {
      asked.push([url, showName]);
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 15));
      running--;
      if (/archive/.test(url)) throw new Error('HTTP 404\nitem not found');
      return /playlist/.test(url) ? [{ id: 'a', title: 'Doug S01E01', duration: 1400 }, { id: 'b', title: 'Doug promo', duration: 30 }] : [{ id: 'c', title: 'A clip', duration: 45 }];
    },
    filter: (videos, { category }) => ({ kept: videos.filter((v) => category !== 'Shows' || v.duration >= 900), dropped: [] }),
  };
  const shows = await my.checkLinks(links, null, deps, 2);
  assert.deepEqual(shows, [
    { url: `https://www.youtube.com/playlist?list=${PL}`, name: 'Doug', kind: 'playlist', ok: true, total: 2, kept: 1, sample: 'Doug S01E01' },
    { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', name: '', kind: 'video', ok: true, total: 1, kept: 0, sample: 'A clip' },
    { url: 'https://archive.org/details/gone', name: '', kind: 'archive', ok: false, error: 'HTTP 404 item not found' },
  ], 'in the order they were pasted, a failure is one line and not the end of the check');
  assert.deepEqual(asked[0], [`https://www.youtube.com/playlist?list=${PL}`, 'Doug']);
  assert.equal(most, 2, 'two at a time');
  assert.equal((await my.checkLinks(links, 'Commercials', deps))[1].kept, 1);
  assert.deepEqual(await my.checkLinks([], null, deps), []);
});

test('the next free number starts at 300', () => {
  assert.equal(my.nextNumber([]), 300);
  assert.equal(my.nextNumber([12, 95, 300, 301, 303, 1000]), 302);
  assert.equal(my.nextNumber(Array.from({ length: 9700 }, (_, i) => 300 + i)), null);
});

// --- over HTTP --------------------------------------------------------------------------

test('nothing made yet: the form is told what it needs', async () => {
  const r = await call('GET', '/');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.channels, []);
  assert.equal(r.data.nextNumber, 300);
  assert.ok(r.data.categories.includes('Music Videos') && r.data.categories.includes('Cartoons'));
  assert.deepEqual(r.data.limits, { sources: 200, breakSources: 50, check: 30, name: 60, minNumber: 95, maxNumber: 9999 });
});

test('making a channel writes its files, puts it in the lineup and syncs it', async () => {
  const r = await call('POST', '/', good({ category: 'Cartoons' }));
  assert.equal(r.status, 201);
  assert.deepEqual([r.data.ok, r.data.id, r.data.channelId], [true, 'my-saturday-night', 'ch-plugin-saturday-night']);
  assert.deepEqual(here(), ['my-saturday-night.json', 'my-saturday-night.yaml']);
  const ch = db.data.channels.find((c) => c.id === 'ch-plugin-saturday-night');
  assert.deepEqual([ch.channelNumber, ch.name, ch.isPlugin, ch.enabled, ch.settings.shuffle], [300, 'Saturday Night', true, true, true]);
  assert.equal(ch.pluginConfig.category, 'Cartoons');
  assert.deepEqual(ch.pluginConfig.videoSources, [{ showName: 'Doug', url: `https://www.youtube.com/playlist?list=${PL}` }]);
  assert.ok(db.data.channels.some((c) => c.id === 'ch-90s-cartoons'), 'the rest of the lineup is untouched');
  assert.deepEqual(synced, ['ch-plugin-saturday-night']);
  assert.equal(db.writes > 0, true);
  // And it is listed, with the next number moved on
  const list = await call('GET', '/');
  assert.equal(list.data.nextNumber, 301);
  assert.deepEqual(list.data.channels.map((c) => [c.id, c.name, c.channelNumber, c.category, c.shuffle, c.channelId, c.sources.length]),
    [['my-saturday-night', 'Saturday Night', 300, 'Cartoons', true, 'ch-plugin-saturday-night', 1]]);
});

test('a second channel cannot take the first one\'s name or number, or a built-in number', async () => {
  let r = await call('POST', '/', good());
  assert.equal(r.status, 400);
  assert.match(r.data.error, /already a channel called "Saturday Night"/);
  r = await call('POST', '/', good({ name: 'Other' }));
  assert.match(r.data.error, /Channel 300 is already Saturday Night/);
  r = await call('POST', '/', good({ name: 'Other', channelNumber: 12 }));
  assert.match(r.data.error, /whole number from 95/);
  r = await call('POST', '/', good({ name: 'Other', channelNumber: 301, sources: ['https://vimeo.com/1'] }));
  assert.match(r.data.error, /Link 1 is not/);
  assert.deepEqual(here(), ['my-saturday-night.json', 'my-saturday-night.yaml'], 'nothing was written for any of them');
});

test('changing a channel keeps its files, even with a new name', async () => {
  synced.length = 0;
  const r = await call('POST', '/', { id: 'my-saturday-night', name: 'Saturday Late', channelNumber: 300, shuffle: false,
    sources: [{ name: 'Doug', url: `https://www.youtube.com/playlist?list=${PL}` }, { name: 'Clip', url: 'https://youtu.be/dQw4w9WgXcQ' }] });
  assert.equal(r.status, 200);
  assert.deepEqual(here(), ['my-saturday-night.json', 'my-saturday-night.yaml']);
  assert.equal(db.data.channels.some((c) => c.id === 'ch-plugin-saturday-night'), false, 'the old name is gone from the lineup');
  const ch = db.data.channels.find((c) => c.id === 'ch-plugin-saturday-late');
  assert.deepEqual([ch.channelNumber, ch.settings.shuffle, ch.pluginConfig.videoSources.length], [300, false, 2]);
  assert.deepEqual(synced, ['ch-plugin-saturday-late']);
  assert.deepEqual(r.data.channels.map((c) => [c.id, c.name, c.sources.map((s) => s.kind).join()]), [['my-saturday-night', 'Saturday Late', 'playlist,video']]);
  assert.equal((await call('POST', '/', { ...good(), id: 'my-nope' })).status, 404);
});

test('breaks added and taken away again through the form', async () => {
  const body = { id: 'my-saturday-night', name: 'Saturday Late', channelNumber: 300, shuffle: false,
    sources: [{ name: 'Doug', url: `https://www.youtube.com/playlist?list=${PL}` }, { name: 'Clip', url: 'https://youtu.be/dQw4w9WgXcQ' }] };
  let r = await call('POST', '/', { ...body, commercials: [{ name: '80s ads', url: 'https://www.youtube.com/@RetroCommercials' }], bumpers: ['https://archive.org/details/tv-idents'] });
  assert.equal(r.status, 200);
  assert.deepEqual(here(), ['my-saturday-night-bumpers.yaml', 'my-saturday-night-commercials.yaml', 'my-saturday-night.json', 'my-saturday-night.yaml']);
  const ch = db.data.channels.find((c) => c.id === 'ch-plugin-saturday-late');
  assert.deepEqual(ch.pluginConfig.breakSources, {
    commercials: [{ showName: '80s ads', url: 'https://www.youtube.com/@RetroCommercials/videos' }],
    bumpers: [{ showName: 'Bumpers', url: 'https://archive.org/details/tv-idents' }],
  });
  assert.equal(ch.settings.includeCommercials, true, 'a channel with break lists plays them');
  const listed = r.data.channels[0];
  assert.deepEqual([listed.commercials, listed.bumpers], [
    [{ name: '80s ads', url: 'https://www.youtube.com/@RetroCommercials/videos', kind: 'channel' }],
    [{ name: '', url: 'https://archive.org/details/tv-idents', kind: 'archive' }],
  ]);
  r = await call('POST', '/', body);
  assert.deepEqual(here(), ['my-saturday-night.json', 'my-saturday-night.yaml'], 'the break lists go when the boxes are emptied');
  assert.equal(db.data.channels.find((c) => c.id === 'ch-plugin-saturday-late').pluginConfig.breakSources, undefined);
});

test('checking links over HTTP saves nothing', async () => {
  const ytdlp = require('../src/streaming/ytdlp');
  const archive = require('../src/content/archive');
  const real = [ytdlp.listPlaylist, archive.listArchive];
  ytdlp.listPlaylist = async (url) => {
    if (/@Gone/.test(url)) throw new Error('This channel does not exist');
    return Array.from({ length: /playlist/.test(url) ? 3 : 1 }, (_, i) => ({ id: `vid0000000${i}`, title: `Episode ${i + 1}`, duration: 1500, description: '', uploader: 'x' }));
  };
  archive.listArchive = async () => [{ id: 'ia:item/a.mp4', title: 'Ident', duration: 12 }];
  try {
    const before = here();
    const r = await call('POST', '/check', {
      category: 'cartoons',
      sources: [{ name: 'Doug', url: `https://www.youtube.com/playlist?list=${PL}` }, 'https://www.youtube.com/@Gone'],
      bumpers: ['https://archive.org/details/tv-idents'],
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.category, 'Cartoons');
    assert.deepEqual(r.data.sources.map((s) => [s.kind, s.ok, s.total ?? null, s.error ?? null]), [['playlist', true, 3, null], ['channel', false, null, 'This channel does not exist']]);
    assert.deepEqual(r.data.bumpers.map((s) => [s.ok, s.total, s.kept]), [[true, 1, 1]], 'a 12 second ident counts on a bumpers list');
    assert.equal('commercials' in r.data, false);
    assert.deepEqual(here(), before);
    assert.match((await call('POST', '/check', {})).data.error, /at least one link/);
    assert.match((await call('POST', '/check', { sources: ['https://vimeo.com/1'] })).data.error, /Link 1 is not/);
    assert.match((await call('POST', '/check', { sources: Array.from({ length: 31 }, () => 'https://youtu.be/dQw4w9WgXcQ') })).data.error, /up to 30 links at a time/);
    assert.match((await call('POST', '/check', { category: 'Nope', sources: ['https://youtu.be/dQw4w9WgXcQ'] })).data.error, /Unknown channel type/);
  } finally {
    [ytdlp.listPlaylist, archive.listArchive] = real;
  }
});

test('only channels made here can be changed or removed here', async () => {
  // A plugin written by hand, and an IPTV source, sit in the same folder
  fs.writeFileSync(path.join(dir, 'hand-made.json'), JSON.stringify({ name: 'Hand Made', channelNumber: 400, yamlFile: 'hand-made.yaml' }));
  fs.writeFileSync(path.join(dir, 'hand-made.yaml'), `Show - https://www.youtube.com/playlist?list=${PL}\n`);
  fs.writeFileSync(path.join(dir, 'provider.json'), JSON.stringify({ iptv: 'https://provider.example/list.m3u', custom: true }));
  assert.deepEqual(my.list(dir).map((c) => c.id), ['my-saturday-night']);
  for (const id of ['hand-made', 'provider', 'nope', '..%2F..%2Fetc', 'my-saturday-night.json']) {
    assert.equal((await call('DELETE', `/${id}`)).status, 404, id);
  }
  assert.equal((await call('POST', '/', { ...good({ name: 'X', channelNumber: 500 }), id: 'hand-made' })).status, 404);
  assert.equal(here().length, 5);
  // A number a hand-made plugin holds is taken too
  await call('GET', '/');
  const loaded = loadPlugins();
  assert.deepEqual(loaded.map((c) => c.name).sort(), ['Hand Made', 'Saturday Late']);
});

test('removing a channel takes its files and its place in the lineup', async () => {
  const r = await call('DELETE', '/my-saturday-night');
  assert.deepEqual([r.status, r.data.ok, r.data.channels.length], [200, true, 0]);
  assert.deepEqual(here(), ['hand-made.json', 'hand-made.yaml', 'provider.json']);
  assert.equal(db.data.channels.some((c) => c.id === 'ch-plugin-saturday-late'), false);
  assert.ok(db.data.channels.some((c) => c.id === 'ch-plugin-hand-made'), 'the hand-made plugin is still there');
  assert.equal((await call('DELETE', '/my-saturday-night')).status, 404);
});
