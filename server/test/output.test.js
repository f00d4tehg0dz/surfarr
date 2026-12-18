'use strict';

// What the media servers read: lineup.json, the M3U, the XMLTV guide and the
// channel logos, from a small lineup with one channel of every kind.

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const express = require('express');
const { stubDb, video, tmpDir } = require('./helpers');

process.env.PLUGINS_DIR = tmpDir();

const EPOCH = Date.UTC(2024, 0, 1);
const IPTV_ID = 'ch-iptv-tv-one-tv';
const channels = [
  { id: 'ch-80s-cartoons', decade: '80s', category: 'Cartoons', channelNumber: 3, name: '80s Cartoons', enabled: true, settings: {},
    cachedVideos: [video('aaaaaaaaaaa', 1500, { title: 'He-Man & Friends <1>' }), video('ia:item/ep1.mp4', 1300), video('bbbbbbbbbbb', 1400)] },
  { id: 'ch-90s-empty', decade: '90s', category: 'Drama', channelNumber: 4, name: '90s Drama', enabled: true, settings: {}, cachedVideos: [] },
  { id: 'ch-off', decade: '70s', category: 'Shows', channelNumber: 5, name: 'Switched off', enabled: false, settings: {}, cachedVideos: [video('ccccccccccc', 600)] },
  { id: 'ch-live-news', isLive: true, category: 'Live', channelNumber: 200, name: 'News 24/7', enabled: true, settings: {}, liveVideoId: 'ddddddddddd',
    cachedVideos: [{ id: 'ddddddddddd', title: 'News', duration: 0, isLive: true }] },
  { id: IPTV_ID, isLive: true, isIptv: true, iptvSource: 'tv', iptvKey: 'id:one.tv', tvgId: 'one.tv', category: 'Italia "HD"', channelNumber: 1000, name: 'Rai 1', enabled: true, settings: {},
    streamUrls: [{ url: 'https://a.example/one.m3u8' }], logoUrl: 'https://img.example/one.png',
    cachedVideos: [{ id: `iptv:${IPTV_ID}`, title: 'Rai 1', duration: 0, isLive: true }] },
  { id: 'ch-iptv-tv-two', isLive: true, isIptv: true, iptvSource: 'tv', tvgId: '', category: 'Italia', channelNumber: 1001, name: 'No guide', enabled: true, settings: {},
    streamUrls: [{ url: 'https://a.example/two.ts' }], logoUrl: '', cachedVideos: [{ id: 'iptv:ch-iptv-tv-two', duration: 0 }] },
];
stubDb({ startEpoch: EPOCH, channels });

const iptv = require('../src/iptv/iptvSources');
const { generateXMLTV } = require('../src/epg/generator');
const logo = require('../src/hdhr/channelLogo');

const app = express();
app.use('/', require('../src/hdhr/lineupRoute'));
app.use('/', require('../src/routes/m3uRoute'));
app.use('/', logo);

let server;
let base;
test.before(async () => {
  await new Promise((r) => {
    server = app.listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((r) => server.close(r)));

const AIRING = [3, 200, 1000, 1001];

test('lineup.json lists the channels that have something to show', async () => {
  const lineup = await (await fetch(`${base}/lineup.json`)).json();
  assert.deepEqual(lineup.map((c) => Number(c.GuideNumber)), AIRING);
  for (const c of lineup) {
    assert.match(c.URL, /\/stream\//);
    assert.equal(c.VideoCodec, 'H264');
    assert.equal(c.AudioCodec, 'AAC');
  }
  assert.ok(lineup.find((c) => c.GuideName === 'Rai 1').URL.endsWith(`/stream/${IPTV_ID}`));
});

test('the M3U has the same channels, with groups and logos', async () => {
  const res = await fetch(`${base}/playlist.m3u`);
  const text = await res.text();
  assert.ok(text.startsWith('#EXTM3U'));
  const infos = text.split('\n').filter((l) => l.startsWith('#EXTINF'));
  assert.equal(infos.length, AIRING.length);
  const rai = infos.find((l) => l.endsWith(',Rai 1'));
  assert.match(rai, /tvg-logo="https:\/\/img\.example\/one\.png"/, 'an IPTV channel keeps its own logo');
  assert.match(rai, /group-title="Italia 'HD'"/, 'quotes in a group name cannot break the line');
  assert.match(infos.find((l) => l.endsWith(',No guide')), /tvg-logo="http[^"]*\/logo\/ch-iptv-tv-two\.png"/, 'no logo: a generated one');
  assert.match(infos.find((l) => l.includes('News 24/7')), /group-title="Live"/);
  const urls = text.split('\n').filter((l) => /^https?:\/\//.test(l));
  assert.equal(urls.length, AIRING.length);
  assert.ok(urls.every((u) => u.includes('/stream/')), 'players are sent to this server, never straight to the source');
});

test('a logo is a PNG; an unknown channel is a 404', async () => {
  const res = await fetch(`${base}/logo/ch-80s-cartoons.png`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/png');
  const png = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 400, 'width');
  assert.equal(png.readUInt32BE(20), 400, 'height');
  zlib.inflateSync(Buffer.concat(chunks(png, 'IDAT'))); // throws if the image data is corrupt
  assert.equal((await fetch(`${base}/logo/ch-nope.png`)).status, 404);
});

function chunks(png, type) {
  const out = [];
  for (let at = 8; at < png.length; ) {
    const len = png.readUInt32BE(at);
    if (png.toString('latin1', at + 4, at + 8) === type) out.push(png.subarray(at + 8, at + 8 + len));
    at += 12 + len;
  }
  return out;
}

// --- guide -------------------------------------------------------------------

const programmes = (xml, number) =>
  [...xml.matchAll(/<programme start="(\d{14}) [+-]\d{4}" stop="(\d{14}) [+-]\d{4}" channel="ch(\d+)">([\s\S]*?)<\/programme>/g)]
    .filter((m) => Number(m[3]) === number)
    .map((m) => ({ start: m[1], stop: m[2], body: m[4], title: (m[4].match(/<title[^>]*>([^<]*)/) || [])[1] }));

test('the guide is well-formed and covers the same channels', () => {
  const now = EPOCH + 40 * 24 * 3600000;
  const xml = generateXMLTV(channels, now, 6);
  assert.ok(xml.startsWith('<?xml'));
  assert.ok(xml.trimEnd().endsWith('</tv>'));
  assert.deepEqual([...xml.matchAll(/<channel id="ch(\d+)">/g)].map((m) => Number(m[1])), AIRING);
  for (const tag of ['channel', 'programme', 'title', 'display-name']) {
    assert.equal((xml.match(new RegExp(`<${tag}[ >]`, 'g')) || []).length, (xml.match(new RegExp(`</${tag}>`, 'g')) || []).length, `<${tag}> balanced`);
  }
  assert.ok(!/&(?!amp;|lt;|gt;|quot;|apos;|#)/.test(xml), 'no bare ampersands');
  assert.ok(xml.includes('He-Man &amp; Friends &lt;1&gt;'));
});

test('a scheduled channel has back-to-back programmes', () => {
  const now = EPOCH + 40 * 24 * 3600000;
  const list = programmes(generateXMLTV(channels, now, 6), 3);
  assert.ok(list.length >= 10, `${list.length} programmes in six hours of ~23 minute episodes`);
  for (let i = 1; i < list.length; i++) assert.equal(list[i].start, list[i - 1].stop, 'no gaps, no overlaps');
});

test('an IPTV channel shows its imported guide, or hourly blocks without one', () => {
  const now = EPOCH + 40 * 24 * 3600000;
  iptv._guides.set('tv', { matched: new Map(), channels: [], errors: [], programmes: new Map([['id:one.tv', [
    { start: now - 1800000, stop: now + 1800000, title: 'TG1 & Meteo', desc: 'Le notizie', icon: 'https://img.example/tg1.jpg' },
    { start: now + 1800000, stop: now + 5400000, title: 'Film', desc: '', icon: '' },
    { start: now + 30 * 3600000, stop: now + 31 * 3600000, title: 'Outside the window', desc: '', icon: '' },
  ]]]) });
  try {
    const xml = generateXMLTV(channels, now, 6);
    const rai = programmes(xml, 1000);
    assert.deepEqual(rai.map((p) => p.title), ['TG1 &amp; Meteo', 'Film']);
    assert.ok(rai[0].body.includes('<desc lang="en">Le notizie</desc>'));
    assert.ok(rai[0].body.includes('https://img.example/tg1.jpg'));
    const noGuide = programmes(xml, 1001);
    assert.ok(noGuide.length >= 6, 'hourly blocks');
    assert.ok(xml.includes('<icon src="https://img.example/one.png"'), 'channel icon is the playlist logo');
  } finally {
    iptv._guides.clear();
  }
});
