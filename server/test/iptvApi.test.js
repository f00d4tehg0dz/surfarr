'use strict';

// Adding IPTV sources from the dashboard: checking a config, previewing a
// playlist, picking channels, saving, removing — and the HTTP API on top.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const express = require('express');
const { stubDb, tmpDir, serve, quiet } = require('./helpers');

const dir = tmpDir();
process.env.PLUGINS_DIR = dir;
process.env.REMOTE_API_URL = '';
delete process.env.ADMIN_TOKEN;
delete process.env.PLUGIN_ADMIN_KEY;

const db = stubDb({ channels: [] });
const iptv = require('../src/iptv/iptvSources');
const { playlistGuideUrl } = require('../src/iptv/m3u');
const { channelIds } = require('../src/iptv/xmltv');

const M3U = `#EXTM3U x-tvg-url="https://guide.example/all.xml.gz,https://guide.example/other.xml"
#EXTINF:-1 tvg-id="one.tv" tvg-logo="https://img.example/one.png" tvg-chno="5" group-title="News",One
https://user:pw@a.example/one.m3u8?token=SECRET
#EXTINF:-1 tvg-id="one.tv",One backup
https://b.example/one.m3u8
#EXTINF:-1 tvg-id="two.tv" group-title="News",Two
https://a.example/two.ts
#EXTINF:-1 group-title="Movies",Three HD
https://a.example/three.ts
#EXTINF:-1 group-title="Movies",Four
https://a.example/four.ts
`;
const GUIDE = '<tv><channel id="ONE.tv"><display-name>One</display-name></channel><channel id="other"/></tv>';

const write = (name, body) => fs.writeFileSync(path.join(dir, name), typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
const silently = async (fn) => {
  const q = quiet();
  try {
    return await fn();
  } finally {
    q.restore();
  }
};
const status = (fn) => {
  try {
    fn();
  } catch (err) {
    return err.status;
  }
  return 0;
};

test.beforeEach(() => {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true });
  db.data.channels = [];
  delete db.data.iptv;
});

// --- config ------------------------------------------------------------------

test('a config is cleaned down to the keys a source file has', () => {
  const cfg = iptv.normalizeConfig({
    name: '  Italian TV ', iptv: ' https://example.com/it.m3u?username=u&password=p ', epg: 'https://example.com/it.xml.gz',
    channelNumberStart: '1000', numberOffset: 0, keepNumbers: true, group: 'Italia', include: ['rai1.it', ' Rai 2 ', 'rai1.it', '', 7],
    enabled: false, yamlFile: 'x.yaml', somethingElse: true,
  });
  assert.deepEqual(cfg, {
    name: 'Italian TV', iptv: 'https://example.com/it.m3u?username=u&password=p', epg: 'https://example.com/it.xml.gz',
    channelNumberStart: 1000, numberOffset: 0, keepNumbers: true, group: 'Italia', include: ['rai1.it', 'Rai 2'], enabled: false,
  });
  assert.deepEqual(Object.keys(cfg), ['name', 'iptv', 'epg', 'channelNumberStart', 'numberOffset', 'keepNumbers', 'group', 'include', 'enabled']);
});

test('the name defaults to the playlist host, and "m3u" works like "iptv"', () => {
  assert.equal(iptv.normalizeConfig({ iptv: 'https://www.example.com/tv.m3u' }).name, 'example.com');
  assert.equal(iptv.normalizeConfig({ m3u: 'mine.m3u' }).name, 'mine');
  assert.deepEqual(iptv.normalizeConfig({ name: 'A', iptv: 'http://a.example/x', include: [] }), { name: 'A', iptv: 'http://a.example/x' });
});

test('bad configs are refused with a reason', () => {
  const bad = [
    null, 'https://example.com/tv.m3u', [], {},
    { iptv: '' }, { iptv: 42 },
    { iptv: 'ftp://example.com/tv.m3u' },
    { iptv: 'https://user:pass@example.com/tv.m3u' },
    { iptv: 'https://example.com/tv.m3u', epg: 'file:///etc/passwd' },
    { iptv: 'https://example.com/tv.m3u', channelNumberStart: 0 },
    { iptv: 'https://example.com/tv.m3u', channelNumberStart: 'abc' },
    { iptv: 'https://example.com/tv.m3u', numberOffset: 1.5 },
    { iptv: 'https://example.com/tv.m3u', include: 'rai1' },
    { iptv: 'https://example.com/tv.m3u', name: '!!!' },
    { iptv: 'https://example.com/' + 'x'.repeat(2100) },
  ];
  for (const cfg of bad) assert.equal(status(() => iptv.normalizeConfig(cfg)), 400, JSON.stringify(cfg).slice(0, 80));
});

test('from the dashboard a file is a name in the plugins folder, never a path', () => {
  assert.equal(iptv.normalizeConfig({ iptv: 'my list (2).m3u8' }).iptv, 'my list (2).m3u8');
  assert.equal(iptv.normalizeConfig({ iptv: 'a.m3u', epg: 'guide.xml.gz' }).epg, 'guide.xml.gz');
  for (const p of ['../secret.m3u', '/etc/passwd', 'sub/list.m3u', 'C:\\lists\\tv.m3u', '..\\tv.m3u', 'db.json', '.env', 'file:///etc/passwd']) {
    assert.equal(status(() => iptv.normalizeConfig({ iptv: p })), 400, p);
    assert.equal(status(() => iptv.normalizeConfig({ iptv: 'a.m3u', epg: p })), 400, `epg ${p}`);
  }
});

test('the guide a playlist names in its first line', () => {
  assert.equal(playlistGuideUrl(M3U), 'https://guide.example/all.xml.gz');
  assert.equal(playlistGuideUrl('\uFEFF#EXTM3U url-tvg="http://g.example/x.xml"\n'), 'http://g.example/x.xml');
  assert.equal(playlistGuideUrl('#EXTM3U\n#EXTINF:-1 x-tvg-url="https://no.example",A\nhttp://a/b'), '');
  assert.equal(playlistGuideUrl('#EXTM3U x-tvg-url="javascript:alert(1)"'), '');
  assert.equal(playlistGuideUrl(''), '');
});

test('channelIds lists what a guide covers', () => {
  assert.deepEqual([...channelIds(GUIDE)].sort(), ['one.tv', 'other']);
  assert.deepEqual([...channelIds('<tv><programme start="1" channel="A &amp; B"><title>x</title></programme></tv>')], ['a & b']);
  assert.equal(channelIds('').size, 0);
});

// --- preview -----------------------------------------------------------------

test('preview shows what is in a playlist without saving anything', async () => {
  const asked = [];
  const p = await iptv.preview(
    { iptv: 'https://example.com/tv.m3u', epg: 'https://example.com/guide.xml.gz', include: ['two.tv'] },
    {
      readLocation: async (loc) => {
        asked.push(loc);
        return loc.endsWith('.gz') ? zlib.gzipSync(GUIDE) : Buffer.from(M3U);
      },
    }
  );
  assert.deepEqual(asked, ['https://example.com/tv.m3u', 'https://example.com/guide.xml.gz']);
  assert.equal(p.total, 4);
  assert.equal(p.truncated, false);
  assert.deepEqual(p.channels.map((c) => [c.key, c.name, c.group, c.streams, c.hasGuide]), [
    ['id:one.tv', 'One', 'News', 2, true],
    ['id:two.tv', 'Two', 'News', 1, false],
    ['name:three-hd', 'Three HD', 'Movies', 1, false],
    ['name:four', 'Four', 'Movies', 1, false],
  ]);
  assert.equal(p.channels[0].chno, 5);
  assert.equal(p.channels[0].logo, 'https://img.example/one.png');
  assert.deepEqual(p.groups, [{ name: 'Movies', count: 2 }, { name: 'News', count: 2 }]);
  assert.deepEqual(p.guide, { ok: true, channels: 1 });
  assert.equal(p.suggestedEpg, '', 'a guide was given, so none is suggested');
  assert.deepEqual(p.config.include, ['two.tv'], 'the choice made earlier comes back for the dashboard to tick');
  assert.ok(!JSON.stringify(p.channels).includes('SECRET'), 'stream addresses are not sent to the browser');
  assert.deepEqual(fs.readdirSync(dir), [], 'nothing was written');
  assert.equal(db.data.iptv, undefined);
});

test('preview suggests the playlist\'s own guide and reads files from the plugins folder', async () => {
  write('tv.m3u', M3U);
  const p = await iptv.preview({ iptv: 'tv.m3u' });
  assert.equal(p.total, 4);
  assert.equal(p.guide, null);
  assert.equal(p.suggestedEpg, 'https://guide.example/all.xml.gz');
  assert.equal(p.config.name, 'tv');
});

test('preview says what went wrong', async () => {
  const code = async (cfg, readLocation) => {
    try {
      await iptv.preview(cfg, { readLocation });
    } catch (err) {
      return [err.status, err.message];
    }
    return [0, ''];
  };
  const down = await code({ iptv: 'https://example.com/tv.m3u' }, async () => {
    throw new Error('HTTP 403');
  });
  assert.equal(down[0], 502);
  assert.match(down[1], /HTTP 403/);
  const html = await code({ iptv: 'https://example.com/tv.m3u' }, async () => Buffer.from('<html>Please log in</html>'));
  assert.equal(html[0], 422);
  assert.equal((await code({ iptv: 'missing.m3u' }))[0], 502);
  assert.equal((await code({ iptv: '/etc/passwd' }))[0], 400);

  // A guide that can't be read is reported, the playlist still previews
  const p = await iptv.preview({ iptv: 'https://example.com/tv.m3u', epg: 'https://example.com/g.xml' }, {
    readLocation: async (loc) => {
      if (loc.endsWith('.xml')) throw new Error('HTTP 404');
      return Buffer.from(M3U);
    },
  });
  assert.equal(p.total, 4);
  assert.deepEqual(p.guide, { ok: false, channels: 0, error: 'HTTP 404' });
});

// --- saving ------------------------------------------------------------------

test('saving writes the same file you would write by hand', () => {
  const saved = iptv.saveSource({ name: 'Italian TV', iptv: 'https://example.com/it.m3u', channelNumberStart: 1000, include: ['one.tv'], junk: 1 });
  assert.equal(saved.id, 'italian-tv');
  assert.equal(saved.file, 'italian-tv.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'italian-tv.json'), 'utf8')), {
    name: 'Italian TV', iptv: 'https://example.com/it.m3u', channelNumberStart: 1000, include: ['one.tv'],
  });
  const [src] = iptv.loadSources(dir);
  assert.equal(src.id, 'italian-tv');
  assert.deepEqual(src.include, ['one.tv']);
});

test('a new source cannot take the name of another source or of a plugin', () => {
  iptv.saveSource({ name: 'My TV', iptv: 'https://example.com/a.m3u' });
  assert.equal(status(() => iptv.saveSource({ name: 'my tv', iptv: 'https://example.com/b.m3u' })), 409);
  write('cartoons.json', { name: 'Cartoons', channelNumber: 120, yamlFile: 'cartoons.yaml' });
  assert.equal(status(() => iptv.saveSource({ name: 'Cartoons', iptv: 'https://example.com/c.m3u' })), 409);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'cartoons.json'), 'utf8')).yamlFile, 'cartoons.yaml', 'the plugin is untouched');
});

test('editing keeps the file (and so the channel numbers), even when renamed', () => {
  write('Italy.json', { name: 'Italy', iptv: 'https://example.com/a.m3u' });
  const saved = iptv.saveSource({ name: 'Italia HD', iptv: 'https://example.com/b.m3u' }, { id: 'italy' });
  assert.equal(saved.id, 'italy');
  assert.equal(saved.file, 'Italy.json');
  assert.deepEqual(fs.readdirSync(dir), ['Italy.json']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'Italy.json'), 'utf8')).iptv, 'https://example.com/b.m3u');
  assert.equal(status(() => iptv.saveSource({ iptv: 'https://example.com/b.m3u' }, { id: 'gone' })), 404);
});

test('deleting removes only IPTV source files', () => {
  iptv.saveSource({ name: 'My TV', iptv: 'https://example.com/a.m3u' });
  write('cartoons.json', { name: 'Cartoons', channelNumber: 120, yamlFile: 'cartoons.yaml' });
  assert.equal(iptv.deleteSource('cartoons'), false, 'a plugin is not an IPTV source');
  assert.equal(iptv.deleteSource('nope'), false);
  assert.equal(iptv.deleteSource('my-tv'), true);
  assert.deepEqual(fs.readdirSync(dir), ['cartoons.json']);
});

test('"include" keeps only the chosen channels: by tvg-id, by name or by key', async () => {
  write('tv.m3u', M3U);
  write('tv.json', { name: 'TV', iptv: 'tv.m3u', channelNumberStart: 1000, include: ['ONE.TV', 'three hd', 'name:four', 'not in the list'] });
  await silently(() => iptv.refresh(db));
  assert.deepEqual(iptv.channelsFromCache(db).map((c) => [c.channelNumber, c.name]), [[1000, 'One'], [1001, 'Three HD'], [1002, 'Four']]);

  // Choosing fewer later: the ones that stay keep their numbers
  write('tv.json', { name: 'TV', iptv: 'tv.m3u', channelNumberStart: 1000, include: ['name:four'] });
  await silently(() => iptv.refresh(db));
  assert.deepEqual(iptv.channelsFromCache(db).map((c) => [c.channelNumber, c.name]), [[1002, 'Four']]);

  // Nothing chosen is in the playlist any more: keep what we had and say so
  write('tv.json', { name: 'TV', iptv: 'tv.m3u', include: ['gone.tv'] });
  const report = await silently(() => iptv.refresh(db));
  assert.equal(report[0].ok, false);
  assert.equal(iptv.channelsFromCache(db).length, 1);
  assert.match(iptv.listSources(db)[0].error, /chosen channels/);
});

test('refresh({ only }) reads one playlist and leaves the others alone', async () => {
  write('a.json', { name: 'A', iptv: 'https://example.com/a.m3u', channelNumberStart: 1000 });
  write('b.json', { name: 'B', iptv: 'https://example.com/b.m3u', channelNumberStart: 2000 });
  const asked = [];
  const readLocation = async (loc) => {
    asked.push(loc);
    return Buffer.from(M3U);
  };
  await silently(() => iptv.refresh(db, { readLocation }));
  asked.length = 0;
  await silently(() => iptv.refresh(db, { readLocation, only: 'b' }));
  assert.deepEqual(asked, ['https://example.com/b.m3u']);
  assert.equal(iptv.channelsFromCache(db).length, 8, 'A still has its channels');
});

test('listSources and nextStart describe what is set up', async () => {
  assert.deepEqual(iptv.listSources(db), []);
  assert.equal(iptv.nextStart(db), 1000);
  write('tv.m3u', M3U);
  write('guide.xml', '<tv><programme start="20200101000000 +0000" stop="20990101000000 +0000" channel="one.tv"><title>Always on</title></programme></tv>');
  write('tv.json', { name: 'My TV', iptv: 'tv.m3u', epg: 'guide.xml', channelNumberStart: 1000, include: ['one.tv', 'two.tv'] });
  write('off.json', { name: 'Off', iptv: 'https://example.com/off.m3u', channelNumberStart: 3000, enabled: false });
  await silently(() => iptv.refresh(db));
  const [off, tv] = iptv.listSources(db);
  assert.deepEqual(
    { id: tv.id, name: tv.name, enabled: tv.enabled, channels: tv.channels, chosen: tv.chosen, first: tv.firstNumber, last: tv.lastNumber, hasGuide: tv.hasGuide, guideChannels: tv.guideChannels, error: tv.error },
    { id: 'tv', name: 'My TV', enabled: true, channels: 2, chosen: 2, first: 1000, last: 1001, hasGuide: true, guideChannels: 1, error: null }
  );
  assert.deepEqual(tv.config, { name: 'My TV', iptv: 'tv.m3u', epg: 'guide.xml', channelNumberStart: 1000, include: ['one.tv', 'two.tv'] });
  assert.ok(tv.fetchedAt);
  assert.equal(off.enabled, false);
  assert.equal(off.channels, 0);
  assert.equal(iptv.nextStart(db), 4000, 'above every source, switched off or not');
});

// --- HTTP API ----------------------------------------------------------------

let api;
let origin;
let base;

test.before(async () => {
  origin = await serve((req, res) => {
    if (req.url.startsWith('/tv.m3u')) return res.end(M3U);
    if (req.url.startsWith('/guide.xml')) return res.end(GUIDE);
    res.writeHead(404);
    res.end('nope');
  });
  const app = express();
  app.use('/api/iptv', express.json({ limit: '2mb' }));
  app.use(express.json());
  app.use('/api/channels', require('../src/routes/channelsRoute'));
  app.use('/api/iptv', require('../src/routes/iptvRoute'));
  await new Promise((r) => {
    api = app.listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${api.address().port}/api`;
});
test.after(async () => {
  await origin.close();
  api.closeAllConnections?.();
  await new Promise((r) => api.close(r));
});

async function call(method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

test('API: preview, add the chosen channels, see them in the lineup, remove them', async () => {
  const empty = await call('GET', '/iptv/sources');
  assert.deepEqual(empty.data, { sources: [], nextStart: 1000, maxChannels: iptv.MAX_CHANNELS });

  const config = { name: 'Test TV', iptv: `${origin.url}/tv.m3u`, epg: `${origin.url}/guide.xml`, channelNumberStart: 1000 };
  const preview = await call('POST', '/iptv/preview', config);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.total, 4);
  assert.equal(preview.data.guide.channels, 1);
  assert.deepEqual(fs.readdirSync(dir), []);

  const picked = preview.data.channels.filter((c) => c.group === 'News').map((c) => c.key);
  const saved = await silently(() => call('POST', '/iptv/sources', { config: { ...preview.data.config, include: picked } }));
  assert.equal(saved.status, 200);
  assert.equal(saved.data.id, 'test-tv');
  assert.equal(saved.data.pending, false);
  assert.equal(saved.data.added > 0, true);
  assert.equal(saved.data.sources[0].channels, 2);
  assert.equal(saved.data.nextStart, 2000);

  const lineup = await call('GET', '/channels?type=live');
  assert.deepEqual(lineup.data.map((c) => [c.channelNumber, c.name, c.isIptv, c.streamCount]), [[1000, 'One', true, 2], [1001, 'Two', true, 1]]);
  const everything = JSON.stringify((await call('GET', '/channels')).data) + JSON.stringify((await call('GET', '/channels/ch-iptv-test-tv-one-tv')).data);
  assert.ok(!everything.includes('SECRET') && !everything.includes('streamUrls'), 'the channel API never hands out stream addresses');
  assert.equal(db.data.channels.find((c) => c.id === 'ch-iptv-test-tv-one-tv').streamUrls.length, 2, 'the server still has them');

  // Edit: choose everything this time
  const edited = await silently(() => call('POST', '/iptv/sources', { id: 'test-tv', config: preview.data.config }));
  assert.equal(edited.data.sources[0].channels, 4);
  assert.equal(db.data.channels.find((c) => c.name === 'One' && c.isIptv).channelNumber, 1000, 'numbers survive an edit');

  // The same name again is refused
  assert.equal((await call('POST', '/iptv/sources', { config })).status, 409);

  const refreshed = await silently(() => call('POST', '/iptv/refresh', { id: 'test-tv' }));
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.data.sources[0].channels, 4);

  const removed = await silently(() => call('DELETE', '/iptv/sources/test-tv'));
  assert.equal(removed.status, 200);
  assert.equal(removed.data.removed, 4);
  assert.deepEqual(removed.data.sources, []);
  assert.equal(db.data.channels.some((c) => c.isIptv), false);
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal((await call('DELETE', '/iptv/sources/test-tv')).status, 404);
});

test('API: bad requests get a reason, not a crash', async () => {
  assert.equal((await call('POST', '/iptv/preview', { iptv: '/etc/passwd' })).status, 400);
  assert.equal((await call('POST', '/iptv/preview', { iptv: `${origin.url}/missing.m3u` })).status, 502);
  assert.equal((await call('POST', '/iptv/sources', { config: { name: 'x' } })).status, 400);
  assert.equal((await call('POST', '/iptv/sources', { id: '../x', config: { iptv: `${origin.url}/tv.m3u` } })).status, 400);
  assert.equal((await call('DELETE', '/iptv/sources/Bad%20Id')).status, 400);
  assert.equal((await call('POST', '/iptv/refresh', { id: 42 })).status, 400);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('API: a long list of chosen channels fits in one request', async () => {
  const include = Array.from({ length: 4000 }, (_, i) => `name:some-quite-long-channel-name-number-${i}`);
  const res = await silently(() => call('POST', '/iptv/sources', { config: { name: 'Big', iptv: `${origin.url}/tv.m3u`, include: [...include, 'one.tv'] } }));
  assert.equal(res.status, 200);
  assert.equal(res.data.sources[0].channels, 1);
  assert.equal(res.data.sources[0].chosen, 4001);
});

test('API: reading the sources needs admin rights too (addresses carry logins)', async () => {
  // No ADMIN_TOKEN in this test, so the rule is "local network only"; a
  // request relayed by a proxy is not known to be local.
  for (const [method, url] of [['GET', '/iptv/sources'], ['POST', '/iptv/preview'], ['POST', '/iptv/refresh']]) {
    const res = await call(method, url, method === 'POST' ? {} : undefined, { 'X-Forwarded-For': '203.0.113.9' });
    assert.equal(res.status, 403, `${method} ${url}`);
    assert.equal(res.data.code, 'PROXY_UNTRUSTED');
  }
});
