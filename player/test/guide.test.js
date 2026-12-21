'use strict';

// The player window's thinking: lineup, guide, now and next, channel changes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const G = require('../ui/lib/guide.js');

const RELAY = 'http://127.0.0.1:50123/token';

test('a tuner lineup becomes channels in number order, reached through the relay', () => {
  const lineup = G.parseLineup([
    { GuideNumber: '105', GuideName: '90s Cartoons', URL: 'http://192.168.1.50:5004/auto/v105' },
    { GuideNumber: '12', GuideName: '80s Shows', URL: 'http://192.168.1.50:5004/auto/v12?x=1' },
    { GuideNumber: 7, GuideName: '', URL: 'http://nas.local/auto/v7' },
    { GuideNumber: '12.1', GuideName: 'Sub', URL: 'http://192.168.1.50:5004/auto/v12.1' },
    { GuideNumber: '9', GuideName: 'No stream', URL: 'http://192.168.1.50:5004/' },
    { GuideNumber: '', GuideName: 'No number', URL: 'http://192.168.1.50:5004/auto/v1' },
    { GuideNumber: '8', GuideName: 'Not a link', URL: 'javascript:alert(1)' },
    null, 'text',
  ], RELAY);
  assert.deepEqual(lineup.map((c) => [c.number, c.name, c.url]), [
    ['7', 'Channel 7', `${RELAY}/auto/v7`],
    ['12', '80s Shows', `${RELAY}/auto/v12?x=1`],
    ['12.1', 'Sub', `${RELAY}/auto/v12.1`],
    ['105', '90s Cartoons', `${RELAY}/auto/v105`],
  ]);
  for (const junk of [null, undefined, {}, 'x', 42]) assert.deepEqual(G.parseLineup(junk, RELAY), []);
});

test("SurfArr's own streams are asked for with their clock kept running across videos", () => {
  const lineup = G.parseLineup([
    { GuideNumber: '12', GuideName: '80s Shows', URL: 'http://192.168.1.50:8888/stream/ch-80s-shows' },
    { GuideNumber: '13', GuideName: 'Already asked', URL: 'http://192.168.1.50:8888/stream/ch-x?format=mp4' },
    { GuideNumber: '5', GuideName: 'HDHomeRun', URL: 'http://192.168.1.20/auto/v5' },
  ], RELAY);
  assert.deepEqual(lineup.map((c) => c.url), [
    `${RELAY}/auto/v5`,
    `${RELAY}/stream/ch-80s-shows?timeline=continuous`,
    `${RELAY}/stream/ch-x?format=mp4`,
  ]);
  assert.equal(lineup[1].path, '/stream/ch-80s-shows', 'the path itself stays as the lineup has it');
});

test('guide times are read in their own time zone', () => {
  assert.equal(G.parseTime('20261220203000 +0000'), Date.UTC(2026, 11, 20, 20, 30, 0));
  assert.equal(G.parseTime('20261220153000 -0500'), Date.UTC(2026, 11, 20, 20, 30, 0));
  assert.equal(G.parseTime('20261221013000 +0500'), Date.UTC(2026, 11, 20, 20, 30, 0));
  assert.equal(G.parseTime('202612202030'), Date.UTC(2026, 11, 20, 20, 30, 0));
  for (const bad of ['', 'soon', null, '2026']) assert.ok(Number.isNaN(G.parseTime(bad)), String(bad));
});

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="ch12"><display-name>80s Shows</display-name><display-name>12</display-name></channel>
  <channel id="bbc.one"><display-name lang="en">BBC One &amp; Friends</display-name></channel>
  <programme start="20261220200000 +0000" stop="20261220203000 +0000" channel="ch12">
    <title lang="en">ALF &amp; Friends</title><desc lang="en">Willie &lt;3 the cat</desc>
  </programme>
  <programme start="20261220203000 +0000" stop="20261220210000 +0000" channel="ch12"><title>Cheers</title></programme>
  <programme start="20261220193000 +0000" stop="20261220200000 +0000" channel="ch12"><title>Earlier</title></programme>
  <programme start="20261220200000 +0000" stop="20261220220000 +0000" channel="bbc.one"><title>The News</title></programme>
  <programme start="20261220200000 +0000" stop="20261220190000 +0000" channel="ch12"><title>Ends before it starts</title></programme>
  <programme start="nonsense" stop="20261220190000 +0000" channel="ch12"><title>No start</title></programme>
</tv>`;

test('a guide is read, put in order, and matched to the lineup', () => {
  const guide = G.parseXmltv(XML);
  assert.deepEqual([...guide.channels.keys()], ['ch12', 'bbc.one']);
  assert.deepEqual(guide.programmes.get('ch12').map((p) => p.title), ['Earlier', 'ALF & Friends', 'Cheers']);
  assert.equal(guide.programmes.get('ch12')[1].desc, 'Willie <3 the cat');
  const lineup = [
    { number: '12', name: '80s Shows' },
    { number: '40', name: 'BBC One & Friends' },
    { number: '99', name: 'Nothing listed' },
  ];
  const matched = G.matchGuide(lineup, guide);
  assert.deepEqual([...matched.keys()], ['12', '40']);
  assert.equal(matched.get('40')[0].title, 'The News', 'matched by name when the ids are the provider\'s own');
  assert.equal(G.matchGuide(lineup, null).size, 0);
  assert.equal(G.parseXmltv('').programmes.size, 0);
  assert.equal(G.parseXmltv('<html>not a guide</html>').channels.size, 0);
});

test('now and next, and how far through', () => {
  const list = G.parseXmltv(XML).programmes.get('ch12');
  const at = (h, m) => Date.UTC(2026, 11, 20, h, m);
  let r = G.nowNext(list, at(20, 15));
  assert.deepEqual([r.now.title, r.next.title, r.progress], ['ALF & Friends', 'Cheers', 0.5]);
  r = G.nowNext(list, at(20, 30));
  assert.deepEqual([r.now.title, r.next, r.progress], ['Cheers', null, 0]);
  r = G.nowNext(list, at(19, 0));
  assert.deepEqual([r.now, r.next.title], [null, 'Earlier'], 'before the guide starts');
  assert.deepEqual(G.nowNext(list, at(23, 0)), { now: null, next: null, progress: 0 });
  assert.deepEqual(G.nowNext(undefined, at(20, 0)), { now: null, next: null, progress: 0 });
});

test('channel up and down go round, and typed digits find a channel', () => {
  assert.deepEqual([G.step(5, 0, 1), G.step(5, 4, 1), G.step(5, 0, -1), G.step(5, 2, -7), G.step(0, 0, 1)], [1, 0, 4, 0, -1]);
  const lineup = [{ number: '7' }, { number: '12' }, { number: '105' }, { number: '120' }];
  assert.deepEqual(['12', '1', '10', '7', '120', '9', '', ' 105 '].map((t) => G.findByNumber(lineup, t)), [1, 1, 2, 0, 3, -1, -1, 2]);
});

test('the versions agree, so the installer, the app and the tag say the same', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const pkg = JSON.parse(read('package.json')).version;
  assert.match(pkg, /^\d+\.\d+\.\d+$/);
  assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).version, pkg);
  assert.equal(/^version = "([^"]+)"/m.exec(read('src-tauri/Cargo.toml'))[1], pkg);
  assert.equal(/^version = "([^"]+)"/m.exec(read('core/Cargo.toml'))[1], pkg);
});
