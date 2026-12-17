'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const { parseXmltvDate, extractProgrammes, decodeGuide, decodeEntities } = require('../src/iptv/xmltv');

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

test('extractProgrammes keeps the wanted channels inside the window, in order', () => {
  const from = Date.UTC(2024, 11, 25, 0);
  const to = Date.UTC(2024, 11, 26, 0);
  const out = extractProgrammes(GUIDE, new Set(['rai1.it']), from, to);
  assert.deepEqual([...out.keys()], ['rai1.it'], 'ids are matched without regard to case');
  const list = out.get('rai1.it');
  assert.deepEqual(list.map((p) => p.title), ['Unomattina', 'TG1 & Meteo']);
  assert.equal(list[1].desc, 'Le notizie');
  assert.equal(list[1].icon, 'https://img.example/tg1.jpg');
  assert.equal(list[1].start, Date.UTC(2024, 11, 25, 10));
});

test('extractProgrammes with no id filter returns every channel', () => {
  const out = extractProgrammes(GUIDE, null, 0, Date.UTC(2030, 0, 1));
  assert.deepEqual([...out.keys()].sort(), ['other.tv', 'rai1.it']);
  assert.equal(out.get('rai1.it').length, 3);
});

test('extractProgrammes survives junk', () => {
  assert.equal(extractProgrammes('', null, 0, 1).size, 0);
  assert.equal(extractProgrammes('<tv><programme start="x" channel="a"><title>t</title></programme></tv>', null, 0, 9e15).size, 0);
});

test('decodeGuide unpacks gzip by its magic bytes', () => {
  assert.equal(decodeGuide(zlib.gzipSync(Buffer.from(GUIDE))), GUIDE);
  assert.equal(decodeGuide(Buffer.from(GUIDE)), GUIDE);
});
