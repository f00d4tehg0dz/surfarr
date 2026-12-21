'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, quiet } = require('./helpers');

const dir = tmpDir();
process.env.PLUGINS_DIR = dir;
process.env.IPTV_MAX_CHANNELS = '3';

const iptv = require('../src/iptv/iptvSources');

const M3U = `#EXTM3U
#EXTINF:-1 tvg-id="one.tv" tvg-logo="https://img.example/one.png" tvg-chno="5" group-title="News",One
https://a.example/one.m3u8
#EXTINF:-1 tvg-id="one.tv",One backup
https://b.example/one.m3u8
#EXTINF:-1 tvg-logo="/relative/logo.png",Two
https://a.example/two.ts
`;

const stamp = (d) => d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
const guide = () => {
  const now = Date.now();
  const at = (h) => stamp(new Date(now + h * 3600000));
  return `<tv><programme start="${at(-0.5)}" stop="${at(0.5)}" channel="ONE.tv"><title>On now</title></programme>
<programme start="${at(0.5)}" stop="${at(1.5)}" channel="one.tv"><title>Up next</title></programme>
<programme start="${at(100)}" stop="${at(101)}" channel="one.tv"><title>Too far ahead</title></programme></tv>`;
};

function write(name, obj) {
  fs.writeFileSync(path.join(dir, name), typeof obj === 'string' ? obj : JSON.stringify(obj));
}

test.beforeEach(() => {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true });
});

test('loadSources finds IPTV sources and leaves ordinary plugins alone', () => {
  write('italy.json', { name: 'Italian TV', iptv: 'https://example.com/it.m3u', epg: 'guide.xml', channelNumberStart: 1000, numberOffset: '2000', group: 'Italia' });
  write('local.json', { m3u: 'local.m3u', enabled: false });
  write('cartoons.json', { name: 'Cartoons', channelNumber: 120, yamlFile: 'cartoons.yaml' });
  write('broken.json', '{ nope');
  const sources = iptv.loadSources(dir);
  assert.deepEqual(sources.map((s) => s.id), ['italy', 'local']);
  const [italy, local] = sources;
  assert.equal(italy.name, 'Italian TV');
  assert.equal(italy.playlist, 'https://example.com/it.m3u');
  assert.equal(italy.epg, path.resolve(dir, 'guide.xml'));
  assert.equal(italy.start, 1000);
  assert.equal(italy.offset, 2000);
  assert.equal(italy.group, 'Italia');
  assert.equal(local.playlist, path.resolve(dir, 'local.m3u'));
  assert.equal(local.enabled, false);
  assert.equal(local.name, 'local');
  assert.equal(iptv.isIptvConfig({ iptv: 'x.m3u' }), true);
  assert.equal(iptv.isIptvConfig({ yamlFile: 'x.yaml' }), false);
  assert.deepEqual(iptv.loadSources(path.join(dir, 'missing')), []);
});

test('refresh reads a local playlist and builds channels', async () => {
  write('tv.json', { name: 'My TV', iptv: 'tv.m3u', channelNumberStart: 1000 });
  write('tv.m3u', M3U);
  const db = { data: {} };
  const q = quiet();
  let report;
  try {
    report = await iptv.refresh(db);
  } finally {
    q.restore();
  }
  assert.deepEqual(report, [{ id: 'tv', ok: true, channels: 2 }]);
  const channels = iptv.channelsFromCache(db);
  assert.equal(channels.length, 2);
  const one = channels[0];
  assert.equal(one.id, 'ch-iptv-tv-one-tv');
  assert.equal(one.channelNumber, 1000);
  assert.equal(one.isIptv, true);
  assert.equal(one.isLive, true);
  assert.equal(one.category, 'News');
  assert.equal(one.logoUrl, 'https://img.example/one.png');
  assert.equal(one.tvgId, 'one.tv');
  assert.deepEqual(one.streamUrls.map((s) => s.url), ['https://a.example/one.m3u8', 'https://b.example/one.m3u8']);
  assert.equal(one.settings.includeCommercials, false);
  assert.equal(one.cachedVideos.length, 1);
  assert.equal(channels[1].logoUrl, '', 'a logo that is not an http(s) URL is dropped');
  assert.equal(channels[1].category, 'My TV', 'no group-title: the source name');
});

test('a playlist that cannot be read keeps the channels and numbers from last time', async () => {
  write('tv.json', { iptv: 'https://example.com/tv.m3u', channelNumberStart: 1000 });
  const db = { data: {} };
  const q = quiet();
  try {
    await iptv.refresh(db, { readLocation: async () => Buffer.from(M3U) });
    const before = iptv.channelsFromCache(db).map((c) => [c.id, c.channelNumber]);

    const report = await iptv.refresh(db, {
      readLocation: async () => {
        throw new Error('HTTP 503');
      },
    });
    assert.equal(report[0].ok, false);
    assert.equal(report[0].error, 'HTTP 503');
    assert.deepEqual(iptv.channelsFromCache(db).map((c) => [c.id, c.channelNumber]), before);

    // Empty playlist = a broken download, not "delete every channel"
    await iptv.refresh(db, { readLocation: async () => Buffer.from('#EXTM3U\n') });
    assert.equal(iptv.channelsFromCache(db).length, 2);

    // New channel first in the file: the old ones keep their numbers
    await iptv.refresh(db, { readLocation: async () => Buffer.from('#EXTINF:-1,Zero\nhttps://a.example/zero\n' + M3U) });
    const after = new Map(iptv.channelsFromCache(db).map((c) => [c.id, c.channelNumber]));
    for (const [id, n] of before) assert.equal(after.get(id), n);
    assert.equal(after.get('ch-iptv-tv-zero'), 1002);
  } finally {
    q.restore();
  }
});

test('IPTV_MAX_CHANNELS caps a huge playlist', async () => {
  write('big.json', { iptv: 'https://example.com/big.m3u' });
  const big = Array.from({ length: 10 }, (_, i) => `#EXTINF:-1,Ch ${i}\nhttps://a.example/${i}`).join('\n');
  const db = { data: {} };
  const q = quiet();
  try {
    await iptv.refresh(db, { readLocation: async () => Buffer.from(big) });
  } finally {
    q.restore();
  }
  assert.equal(iptv.channelsFromCache(db).length, 3);
  assert.ok(q.lines.some((l) => l.includes('IPTV_MAX_CHANNELS')));
});

test('removing or disabling a source removes its channels', async () => {
  write('tv.json', { iptv: 'tv.m3u' });
  write('tv.m3u', M3U);
  const db = { data: {} };
  const q = quiet();
  try {
    await iptv.refresh(db);
    assert.equal(iptv.channelsFromCache(db).length, 2);
    write('tv.json', { iptv: 'tv.m3u', enabled: false });
    await iptv.refresh(db);
    assert.equal(iptv.channelsFromCache(db).length, 0);
    assert.deepEqual(db.data.iptv, {});
  } finally {
    q.restore();
  }
});

test('the guide is matched to channels by tvg-id', async () => {
  write('tv.json', { iptv: 'tv.m3u', epg: 'guide.xml' });
  write('tv.m3u', M3U);
  write('guide.xml', guide());
  const db = { data: {} };
  const q = quiet();
  try {
    await iptv.refresh(db);
  } finally {
    q.restore();
  }
  const [one, two] = iptv.channelsFromCache(db);
  const now = Date.now();
  const list = iptv.programmesFor(one, now, now + 24 * 3600000);
  assert.deepEqual(list.map((p) => p.title), ['On now', 'Up next']);
  assert.deepEqual(iptv.programmesFor(two, now, now + 24 * 3600000), [], 'no tvg-id, no guide');
  assert.deepEqual(iptv.programmesFor({ isIptv: false }, 0, 1), []);
});

test('channelsFromCache tolerates an empty or missing cache', () => {
  assert.deepEqual(iptv.channelsFromCache({ data: {} }), []);
  assert.deepEqual(iptv.channelsFromCache(null), []);
  assert.deepEqual(iptv.channelsFromCache({ data: { iptv: { x: { channels: [{ key: 'name:a', name: 'A', streams: [] }] } } } }), []);
});

test('cleanName takes a word off the front or the end of a name, and the separators with it', () => {
  const cases = {
    'USA- FXX': 'FXX',
    'USA | ESPN': 'ESPN',
    '[USA] CNN': 'CNN',
    '(USA) HBO': 'HBO',
    'usa: AMC': 'AMC',
    'USA  FOX NEWS': 'FOX NEWS',
    '|USA| CNN': 'CNN',
    'Fox (USA)': 'Fox',
    'USA- USA Network': 'USA Network', // the channel's own name stays
    'US: USA Network': 'US: USA Network', // not at an end
    USATODAY: 'USATODAY', // not a word of its own
    USA: 'USA', // nothing would be left
  };
  for (const [name, want] of Object.entries(cases)) assert.equal(iptv.cleanName(name, ['USA']), want, name);
  assert.equal(iptv.cleanName('USA: AMC HD', ['USA', 'HD']), 'AMC');
  assert.equal(iptv.cleanName('UK ✦ BBC One', ['uk']), 'BBC One');
  assert.equal(iptv.cleanName('C++ (A.B.)', ['A.B.']), 'C++', 'what is typed is taken literally, not as a pattern');
  assert.equal(iptv.cleanName('USA- FXX', []), 'USA- FXX');
  assert.equal(iptv.cleanName('USA- FXX'), 'USA- FXX');
});

test('names: words taken out of every name, a name set by hand, and the guide still matched on the playlist name', async () => {
  const playlist = `#EXTM3U
#EXTINF:-1 tvg-id="fxx.us",USA- FXX
https://a.example/fxx.ts
#EXTINF:-1,USA | ESPN
https://a.example/espn.ts
#EXTINF:-1,USA- USA Network
https://a.example/usa.ts
`;
  const stampAt = (h) => stamp(new Date(Date.now() + h * 3600000));
  const epg = `<tv><channel id="espn.us"><display-name>USA | ESPN</display-name></channel>
<programme start="${stampAt(-0.5)}" stop="${stampAt(0.5)}" channel="espn.us"><title>SportsCenter</title></programme></tv>`;
  write('tv.json', { iptv: 'tv.m3u', epg: 'guide.xml', removeFromNames: ['USA'], names: { 'name:usa-espn': 'ESPN East' } });
  write('tv.m3u', playlist);
  write('guide.xml', epg);
  const db = { data: {} };
  const q = quiet();
  try {
    await iptv.refresh(db);
  } finally {
    q.restore();
  }
  const channels = iptv.channelsFromCache(db);
  assert.deepEqual(channels.map((c) => c.name), ['FXX', 'ESPN East', 'USA Network']);
  const before = channels.map((c) => c.id);
  assert.deepEqual(iptv.programmesFor(channels[1], Date.now(), Date.now() + 3600000).map((p) => p.title), ['SportsCenter'], 'the guide still finds it by the playlist name');

  const listed = iptv.sourceChannels(db, 'tv');
  assert.equal(listed.channels[0].sourceName, 'USA- FXX');
  assert.equal(listed.channels[1].renamed, 'ESPN East');
  assert.equal(listed.channels[0].renamed, undefined);

  // Taking the rule away needs no fresh read of the playlist: the playlist's names come back,
  // and a channel keeps its id and number
  write('tv.json', { iptv: 'tv.m3u' });
  q.restore();
  const q2 = quiet();
  try {
    await iptv.refresh(db, { readLocation: async () => { throw new Error('offline'); } });
  } finally {
    q2.restore();
  }
  const again = iptv.channelsFromCache(db);
  assert.deepEqual(again.map((c) => c.name), ['USA- FXX', 'USA | ESPN', 'USA- USA Network']);
  assert.deepEqual(again.map((c) => c.id), before);
  assert.equal(iptv.sourceChannels(db, 'tv').channels[0].sourceName, undefined);
});

test('normalizeConfig checks the name settings', () => {
  const ok = iptv.normalizeConfig({ iptv: 'https://p.example/x.m3u', removeFromNames: [' USA ', 'HD', 'USA', ''], names: { 'name:a': ' A ', 'name:b': '' } });
  assert.deepEqual(ok.removeFromNames, ['USA', 'HD']);
  assert.deepEqual(ok.names, { 'name:a': 'A' }, 'an empty name means the playlist\'s');
  assert.deepEqual(iptv.normalizeConfig({ iptv: 'https://p.example/x.m3u', removeFromNames: 'USA, HD' }).removeFromNames, ['USA', 'HD'], 'a comma list is fine too');
  assert.equal('removeFromNames' in iptv.normalizeConfig({ iptv: 'https://p.example/x.m3u', removeFromNames: [] }), false);
  for (const bad of [
    { removeFromNames: 5 },
    { removeFromNames: Array.from({ length: 21 }, (_, i) => `w${i}`) },
    { removeFromNames: ['x'.repeat(41)] },
    { names: ['x'] },
    { names: { 'not-a-key': 'X' } },
    { names: { 'name:a': 7 } },
  ]) {
    assert.throws(() => iptv.normalizeConfig({ iptv: 'https://p.example/x.m3u', ...bad }), /removeFromNames|names|too long/, JSON.stringify(bad).slice(0, 60));
  }
});
