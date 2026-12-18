'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { parseXmltvDate, readGuide, scanXmltv, normName, decodeGuide, decodeEntities } = require('../src/iptv/xmltv');

test('parseXmltvDate understands offsets', () => {
  assert.equal(parseXmltvDate('20241225120000 +0000'), Date.UTC(2024, 11, 25, 12));
  assert.equal(parseXmltvDate('20241225120000 +0100'), Date.UTC(2024, 11, 25, 11));
  assert.equal(parseXmltvDate('20241225120000 -0530'), Date.UTC(2024, 11, 25, 17, 30));
  assert.equal(parseXmltvDate('20241225120000'), Date.UTC(2024, 11, 25, 12), 'no offset means UTC');
  assert.equal(parseXmltvDate('202412251200'), Date.UTC(2024, 11, 25, 12), 'seconds are optional');
  assert.ok(Number.isNaN(parseXmltvDate('yesterday')));
  assert.ok(Number.isNaN(parseXmltvDate('')));
});

test('decodeEntities', () => {
  assert.equal(decodeEntities('Tom &amp; Jerry &lt;3 &#233;t&#xE9; &quot;x&quot;'), 'Tom & Jerry <3 été "x"');
  assert.equal(decodeEntities('<![CDATA[A & B]]>'), 'A & B');
  assert.equal(decodeEntities('&amp;lt;'), '&lt;', 'decoded once, not twice');
});

const GUIDE = `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="Rai1.it"><display-name>Rai 1</display-name></channel>
  <programme start="20241225100000 +0000" stop="20241225110000 +0000" channel="Rai1.it">
    <title lang="it">TG1 &amp; Meteo</title>
    <desc lang="it">Le notizie</desc>
    <icon src="https://img.example/tg1.jpg" />
  </programme>
  <programme start="20241225090000 +0000" stop="20241225100000 +0000" channel="Rai1.it">
    <title>Unomattina</title>
  </programme>
  <programme start="20241225100000 +0000" stop="20241225110000 +0000" channel="other.tv">
    <title>Not wanted</title>
  </programme>
  <programme start="20241226100000 +0000" stop="20241226110000 +0000" channel="Rai1.it">
    <title>Tomorrow</title>
  </programme>
  <programme start="20241225110000 +0000" stop="20241225100000 +0000" channel="Rai1.it">
    <title>Ends before it starts</title>
  </programme>
  <programme start="20241225120000 +0000" stop="20241225130000 +0000" channel="Rai1.it">
    <desc>No title</desc>
  </programme>
</tv>`;

const RAI = [{ key: 'id:rai1.it', name: 'Rai 1', tvgId: 'RAI1.IT' }];
const titles = (r, key) => (r.matched.get(key) ? r.matched.get(key).programmes.map((p) => p.title) : null);
// A guide handed over in small pieces, the way it comes off the network
async function* pieces(text, size) {
  const buf = Buffer.isBuffer(text) ? text : Buffer.from(text);
  for (let at = 0; at < buf.length; at += size) yield buf.subarray(at, at + size);
}

test('readGuide keeps the wanted channels inside the window, in order', async () => {
  const r = await readGuide(GUIDE, { channels: RAI, fromMs: Date.UTC(2024, 11, 25, 0), toMs: Date.UTC(2024, 11, 26, 0) });
  assert.deepEqual([...r.matched.keys()], ['id:rai1.it'], 'ids are matched without regard to case');
  const m = r.matched.get('id:rai1.it');
  assert.deepEqual([m.id, m.name, m.how], ['Rai1.it', 'Rai 1', 'id']);
  assert.deepEqual(m.programmes.map((p) => p.title), ['Unomattina', 'TG1 & Meteo']);
  assert.equal(m.programmes[1].desc, 'Le notizie');
  assert.equal(m.programmes[1].icon, 'https://img.example/tg1.jpg');
  assert.equal(m.programmes[1].start, Date.UTC(2024, 11, 25, 10));
  assert.deepEqual(r.guideChannels, [{ id: 'Rai1.it', name: 'Rai 1' }, { id: 'other.tv', name: 'other.tv' }], 'channels only named by a programme are listed too');
});

test('readGuide gives the same answer however the file is cut up, gzipped or not', async () => {
  const opts = { channels: RAI, fromMs: 0, toMs: Date.UTC(2030, 0, 1) };
  const whole = titles(await readGuide(GUIDE, opts), 'id:rai1.it');
  assert.deepEqual(whole, ['Unomattina', 'TG1 & Meteo', 'Tomorrow']);
  for (const size of [1, 7, 64, 1000]) {
    assert.deepEqual(titles(await readGuide(pieces(GUIDE, size), opts), 'id:rai1.it'), whole, `plain, ${size} bytes at a time`);
    assert.deepEqual(titles(await readGuide(pieces(zlib.gzipSync(GUIDE), size), opts), 'id:rai1.it'), whole, `gzip, ${size} bytes at a time`);
  }
  // A two-byte character cut in half between two pieces
  const accents = '<tv><programme start="20241225100000" stop="20241225110000" channel="rai1.it"><title>Perché no — è così</title></programme></tv>';
  assert.deepEqual(titles(await readGuide(pieces(accents, 3), opts), 'id:rai1.it'), ['Perché no — è così']);
});

test('readGuide survives junk', async () => {
  const any = { channels: [{ key: 'name:a', name: 'a' }] };
  assert.equal((await readGuide('', any)).matched.size, 0);
  assert.equal((await readGuide(Buffer.alloc(0), any)).matched.size, 0);
  assert.equal(titles(await readGuide('<tv><programme start="x" channel="a"><title>t</title></programme></tv>', any), 'name:a').length, 0);
  assert.equal((await readGuide('<tv><programme start="20240101000000" channel="a"><title>never closed', any)).matched.size, 0);
  await assert.rejects(readGuide(Buffer.concat([Buffer.from([0x1f, 0x8b, 8, 0]), Buffer.from('not really gzip')]), any));
});

test('a channel finds its guide by id, then by name, then by a look-alike name', async () => {
  const guide = `<tv>
    <channel id="FoxNews.us"><display-name>US - Fox News HD</display-name></channel>
    <channel id='USA  ESPN'><display-name lang='en'>USA  ESPN</display-name></channel>
    <channel id="x1"><display-name>Sky Cinéma</display-name><display-name>Second name</display-name></channel>
    <channel id="HBOEast.us"><display-name>US - HBO East</display-name></channel>
    <channel id="UsaNetwork.us"><display-name>USA Network</display-name></channel>
    <programme start="20240101000000" stop="20240101010000" channel="FoxNews.us"><title>a</title></programme>
    <programme start='20240101000000' stop='20240101010000' channel='USA  ESPN'><title>b</title></programme>
    <programme start="20240101000000" stop="20240101010000" channel="x1"><title>c</title></programme>
    <programme start="20240101000000" stop="20240101010000" channel="HBOEast.us"><title>d</title></programme>
    <programme start="20240101000000" stop="20240101010000" channel="UsaNetwork.us"><title>e</title></programme>
  </tv>`;
  const channels = [
    { key: 'name:usa-fox-news', name: 'USA  FOX NEWS', tvgId: '', tvgName: 'USA  FOX NEWS' },
    { key: 'name:usa-espn', name: 'USA  ESPN' },
    { key: 'name:second', name: 'Whatever', tvgName: 'second NAME' },
    { key: 'name:sky', name: 'SKY CINEMA FHD' },
    { key: 'name:usa-hbo', name: 'USA  HBO' },
    { key: 'name:usa-usa', name: 'USA  USA NETWORK' },
    { key: 'id:foxnews.us', name: 'Something else entirely', tvgId: 'foxnews.US' },
  ];
  const r = await readGuide(guide, { channels });
  const how = (key) => (r.matched.get(key) ? [r.matched.get(key).id, r.matched.get(key).how] : null);
  assert.deepEqual(how('id:foxnews.us'), ['FoxNews.us', 'id']);
  assert.deepEqual(how('name:usa-fox-news'), ['FoxNews.us', 'similar'], 'country tag, spacing and "HD" aside');
  assert.deepEqual(how('name:usa-espn'), ['USA  ESPN', 'name'], "single-quoted attributes, and an id that is the channel's name");
  assert.deepEqual(how('name:second'), ['x1', 'name'], 'any of the display names, any letter case, tvg-name too');
  assert.deepEqual(how('name:sky'), ['x1', 'similar'], 'accents and "FHD" aside');
  assert.equal(how('name:usa-hbo'), null, '"HBO" is not "HBO East": that would be the wrong times');
  assert.deepEqual(how('name:usa-usa'), ['UsaNetwork.us', 'similar'], '"USA" in front is a tag, "USA Network" is a name');
  assert.equal(normName('US: Fox News Channel 1080p'), 'foxnewschannel');
  assert.equal(normName('[UK] BBC One HD'), 'bbcone');
  assert.equal(normName('ESPN+'), 'espn+');
});

test('a guide channel picked by hand beats everything, and "" means none', async () => {
  const guide = `<tv><channel id="A.us"><display-name>Alpha</display-name></channel><channel id="B.us"><display-name>Beta</display-name></channel>
    <programme start="20240101000000" stop="20240101010000" channel="A.us"><title>on A</title></programme>
    <programme start="20240101000000" stop="20240101010000" channel="B.us"><title>on B</title></programme></tv>`;
  const channels = [{ key: 'name:alpha', name: 'Alpha' }, { key: 'name:beta', name: 'Beta' }, { key: 'name:gamma', name: 'Gamma' }];
  const r = await readGuide(guide, { channels, map: { 'name:alpha': 'b.US', 'name:beta': '', 'name:gamma': 'A.us' } });
  assert.deepEqual(titles(r, 'name:alpha'), ['on B']);
  assert.equal(r.matched.get('name:alpha').how, 'manual');
  assert.equal(r.matched.has('name:beta'), false);
  assert.deepEqual(titles(r, 'name:gamma'), ['on A'], 'two channels may share a guide channel');
});

test('programmes without a stop time run until the next one', async () => {
  const guide = `<tv><programme start="20240101020000" channel="a"><title>Second</title></programme>
    <programme start="20240101000000" channel="a"><title>First</title></programme>
    <programme start="2024-01-01T03:00:00Z" stop="2024-01-01T04:00:00Z" channel="a"><title>ISO dates</title></programme></tv>`;
  const r = await readGuide(guide, { channels: [{ key: 'name:a', name: 'a' }] });
  const list = r.matched.get('name:a').programmes;
  assert.deepEqual(list.map((p) => [p.title, (p.stop - p.start) / 3600000]), [['First', 2], ['Second', 1], ['ISO dates', 1]]);
});

test('channelsOnly reads the channel list and stops there', async () => {
  let read = 0;
  const big = (async function* () {
    yield Buffer.from('<tv><channel id="a"><display-name>A</display-name></channel><channel id="b"/>');
    for (let i = 0; i < 1000; i++) {
      read++;
      yield Buffer.from('<programme start="20240101000000" stop="20240101010000" channel="a"><title>t</title></programme>'.repeat(50));
    }
  })();
  const r = await readGuide(big, { channels: [{ key: 'name:a', name: 'A' }], channelsOnly: true });
  assert.ok(read < 5, `stopped after the channels (${read} of 1000 pieces read)`);
  assert.equal(r.matched.has('name:a'), true);
  assert.equal(r.guideChannels.length, 2);
  // No channel list at all: the programmes have to say which channels there are
  const r2 = await readGuide('<tv><programme start="20240101000000" stop="20240101010000" channel="A"><title>t</title></programme></tv>', { channels: [{ key: 'name:a', name: 'a' }], channelsOnly: true });
  assert.equal(r2.matched.has('name:a'), true);
});

test('scanXmltv hands over each element once, whatever the piece size', async () => {
  const seen = [];
  await scanXmltv(pieces(GUIDE, 5), { onChannel: (head) => seen.push(`c:${head.trim()}`), onProgramme: (head, body) => seen.push(`p:${/<title[^>]*>([^<]*)/.exec(body)?.[1] ?? '-'}`) });
  assert.equal(seen[0], 'c:id="Rai1.it"');
  assert.equal(seen.filter((s) => s.startsWith('p:')).length, 6);
});

test('decodeGuide unpacks gzip by its magic bytes', () => {
  assert.equal(decodeGuide(zlib.gzipSync(Buffer.from(GUIDE))), GUIDE);
  assert.equal(decodeGuide(Buffer.from(GUIDE)), GUIDE);
});
