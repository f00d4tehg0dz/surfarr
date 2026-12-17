'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseM3u, groupChannels, assignNumbers, isAllowedStreamUrl, extraProtocols } = require('../src/iptv/m3u');

const PLAYLIST = `#EXTM3U x-tvg-url="https://example.com/guide.xml"
#EXTINF:-1 tvg-id="rai1.it" tvg-name="Rai 1" tvg-logo="https://img.example/rai1.png" tvg-chno="1" group-title="Italia",Rai 1
#EXTVLCOPT:http-user-agent=Mozilla/5.0 (TV)
#EXTVLCOPT:http-referrer=https://www.rai.it/
https://a.example/rai1/index.m3u8
#EXTINF:-1 tvg-id="rai1.it" group-title="Italia",Rai 1 (backup)
https://b.example/rai1.ts
#EXTINF:-1 tvg-chno="7" group-title="News, World",Sky "Live", 24
http://c.example/sky
#EXTINF:-1,Local File
file:///etc/passwd
#EXTINF:-1,Concat Trick
concat:/etc/passwd|/etc/shadow
#EXTINF:-1,Rai 1
https://d.example/other-rai1
`;

test('parseM3u reads the attributes, the name and the VLC options', () => {
  const entries = parseM3u(PLAYLIST);
  assert.equal(entries.length, 4, 'file: and concat: lines are dropped');
  const rai = entries[0];
  assert.equal(rai.name, 'Rai 1');
  assert.equal(rai.tvgId, 'rai1.it');
  assert.equal(rai.logo, 'https://img.example/rai1.png');
  assert.equal(rai.chno, 1);
  assert.equal(rai.group, 'Italia');
  assert.equal(rai.url, 'https://a.example/rai1/index.m3u8');
  assert.deepEqual(rai.headers, { 'User-Agent': 'Mozilla/5.0 (TV)', Referer: 'https://www.rai.it/' });
});

test('parseM3u copes with commas and quotes inside values', () => {
  const sky = parseM3u(PLAYLIST)[2];
  assert.equal(sky.group, 'News, World');
  assert.equal(sky.name, '24', 'the name is what follows the last comma outside quotes');
  assert.equal(sky.chno, 7);
  assert.deepEqual(sky.headers, {}, 'options do not leak from the entry before');
});

test('parseM3u handles CRLF, a BOM and a bare list of URLs', () => {
  const entries = parseM3u('\uFEFF#EXTM3U\r\nhttp://x.example/one.ts\r\n\r\nhttp://x.example/two.ts\r\n');
  assert.deepEqual(entries.map((e) => e.url), ['http://x.example/one.ts', 'http://x.example/two.ts']);
  assert.equal(entries[0].name, 'one.ts');
  assert.deepEqual(parseM3u(''), []);
  assert.deepEqual(parseM3u(null), []);
});

test('only network streams are allowed', () => {
  assert.equal(isAllowedStreamUrl('https://a.example/x.m3u8'), true);
  assert.equal(isAllowedStreamUrl('http://a.example/x.ts'), true);
  for (const bad of ['file:///etc/passwd', 'concat:a|b', '/etc/passwd', 'rtmp://a.example/live', 'pipe:0', '']) {
    assert.equal(isAllowedStreamUrl(bad), false, bad);
  }
});

test('IPTV_ALLOW_PROTOCOLS adds protocols', () => {
  process.env.IPTV_ALLOW_PROTOCOLS = 'rtmp, udp:';
  try {
    assert.equal(isAllowedStreamUrl('rtmp://a.example/live'), true);
    assert.equal(isAllowedStreamUrl('udp://239.0.0.1:1234'), true);
    assert.equal(isAllowedStreamUrl('file:///etc/passwd'), false);
    process.env.IPTV_ALLOW_PROTOCOLS = 'file, concat, pipe, rtmp';
    assert.equal(isAllowedStreamUrl('file:///etc/passwd'), false, 'local files cannot be switched on');
    assert.equal(isAllowedStreamUrl('concat:a|b'), false);
    assert.equal(isAllowedStreamUrl('pipe:0'), false);
    assert.deepEqual(extraProtocols(), ['rtmp']);
  } finally {
    delete process.env.IPTV_ALLOW_PROTOCOLS;
  }
});

test('groupChannels merges duplicates into one channel with failover URLs', () => {
  const channels = groupChannels(parseM3u(PLAYLIST));
  assert.equal(channels.length, 3);
  const rai = channels[0];
  assert.deepEqual(rai.streams.map((s) => s.url), ['https://a.example/rai1/index.m3u8', 'https://b.example/rai1.ts']);
  assert.equal(rai.streams[0].headers['User-Agent'], 'Mozilla/5.0 (TV)');
  assert.equal(rai.name, 'Rai 1', 'the first entry names the channel');
  // Same name but no tvg-id: a different channel from the one with an id
  assert.equal(channels[2].key, 'name:rai-1');
  assert.deepEqual(channels[2].streams.map((s) => s.url), ['https://d.example/other-rai1']);
});

test('groupChannels does not list the same URL twice', () => {
  const channels = groupChannels(parseM3u('#EXTINF:-1,A\nhttp://x.example/a\n#EXTINF:-1,A\nhttp://x.example/a\n'));
  assert.equal(channels[0].streams.length, 1);
});

const chan = (key, chno = null) => ({ key, chno });

test('assignNumbers counts up from the start number', () => {
  const numbers = {};
  const out = assignNumbers([chan('a'), chan('b'), chan('c')], { numbers, start: 1000 });
  assert.deepEqual([...out.values()], [1000, 1001, 1002]);
  assert.deepEqual(numbers, { a: 1000, b: 1001, c: 1002 });
});

test('a channel keeps its number when the playlist changes', () => {
  const numbers = {};
  assignNumbers([chan('a'), chan('b'), chan('c')], { numbers, start: 1000 });
  // "a" is missing today, "d" is new and listed first
  const out = assignNumbers([chan('d'), chan('c'), chan('b')], { numbers, start: 1000 });
  assert.equal(out.get('b'), 1001);
  assert.equal(out.get('c'), 1002);
  assert.equal(out.get('d'), 1003, 'a missing channel keeps its number reserved');
  // …so when "a" is back tomorrow it is where it was
  const again = assignNumbers([chan('a'), chan('b'), chan('c'), chan('d')], { numbers, start: 1000 });
  assert.deepEqual([again.get('a'), again.get('b'), again.get('c'), again.get('d')], [1000, 1001, 1002, 1003]);
});

test('numbers of channels that are long gone are let go in the end', () => {
  const numbers = {};
  for (let day = 0; day < 40; day++) {
    // A playlist that renames all 100 of its channels every day
    assignNumbers(Array.from({ length: 100 }, (_, i) => chan(`day${day}-ch${i}`)), { numbers, start: 1000 });
  }
  assert.ok(Object.keys(numbers).length <= 1500, `${Object.keys(numbers).length} remembered`);
  const out = assignNumbers([chan('fresh')], { numbers, start: 1000 });
  assert.ok(out.get('fresh') < 3000, 'numbers do not creep upwards for ever');
});

test('numberOffset and keepNumbers use the playlist numbers', () => {
  const offset = assignNumbers([chan('a', 1), chan('b', 7), chan('c')], { numbers: {}, start: 2000, offset: 1000 });
  assert.deepEqual([...offset.values()], [1001, 1007, 2000]);
  const keep = assignNumbers([chan('a', 5), chan('b', 5), chan('c', 0)], { numbers: {}, start: 900, keep: true });
  assert.equal(keep.get('a'), 5);
  assert.equal(keep.get('b'), 900, 'a duplicate number falls back to the next free one');
  assert.equal(keep.get('c'), 901, 'channel 0 is not a usable number');
});
