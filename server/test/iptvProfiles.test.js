'use strict';

// Stream profiles (how an IPTV channel is fetched and handed on), picking a
// channel's guide by hand, and the proxy relay that needs no FFmpeg.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const { stubDb, tmpDir, serve, quiet } = require('./helpers');

const dir = tmpDir();
process.env.PLUGINS_DIR = dir;
process.env.REMOTE_API_URL = '';
delete process.env.ADMIN_TOKEN;
delete process.env.PLUGIN_ADMIN_KEY;

const db = stubDb({ channels: [] });
const iptv = require('../src/iptv/iptvSources');
const profiles = require('../src/iptv/profiles');
const ffmpeg = require('../src/streaming/ffmpeg');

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
const after = (args, flag) => args[args.indexOf(flag) + 1];

const NAMED_M3U = `#EXTM3U
#EXTINF:-1 tvg-id="" tvg-name="USA  FOX NEWS" group-title="United States",USA  FOX NEWS
https://s.example/1/TOKEN/600001
#EXTINF:-1 tvg-id="" tvg-name="USA  LOCAL 9" group-title="United States",USA  LOCAL 9
https://s.example/1/TOKEN/600004
`;
const stamp = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
const prog = (id, title, fromH, toH) => `<programme start="${stamp(Date.now() + fromH * 3600000)}" stop="${stamp(Date.now() + toH * 3600000)}" channel="${id}"><title>${title}</title></programme>`;
const NATIONAL_GUIDE = () => `<tv><channel id="FoxNews.us"><display-name>US - Fox News HD</display-name></channel>
<channel id="KCAL.us"><display-name>US - KCAL 9 Los Angeles</display-name></channel>
${prog('FoxNews.us', 'From the national guide', -1, 1)}${prog('KCAL.us', 'KCAL News', -1, 1)}</tv>`;

// --- profiles ----------------------------------------------------------------

test('three profiles come built in, and the default is plain FFmpeg', () => {
  const d = { data: {} };
  assert.deepEqual(profiles.list(d).map((p) => [p.id, p.mode, p.builtIn]), [['ffmpeg', 'ffmpeg', true], ['proxy', 'proxy', true], ['transcode', 'transcode', true]]);
  assert.equal(profiles.get(d, '').id, 'ffmpeg');
  assert.equal(profiles.get(d, 'deleted-long-ago').id, 'ffmpeg', 'a channel whose profile is gone still plays');
  assert.equal(profiles.get(d, 'proxy').mode, 'proxy');
});

test('a profile of your own is cleaned down to known settings', () => {
  const p = profiles.normalize({
    name: '  My provider ', mode: 'transcode', userAgent: ' VLC/3.0.20 ', referer: 'https://tv.example/', headers: { Origin: 'https://tv.example', 'X-Empty': '' },
    resolution: '1080p', videoBitrate: '4000', audioBitrate: 192, deinterlace: true, reconnect: false, timeoutSeconds: 30, analyze: 'long',
    args: '-i /etc/passwd', command: 'rm -rf /', builtIn: true, id: 'ffmpeg',
  });
  assert.deepEqual(p, {
    name: 'My provider', mode: 'transcode', userAgent: 'VLC/3.0.20', referer: 'https://tv.example/', headers: { Origin: 'https://tv.example' },
    resolution: '1080p', videoBitrate: 4000, audioBitrate: 192, deinterlace: true, reconnect: false, timeoutSeconds: 30, analyze: 'long',
  }, 'no free-form FFmpeg flags, whatever is sent');
  assert.deepEqual(profiles.normalize({ name: 'Plain' }), { name: 'Plain', mode: 'ffmpeg' });
  const bad = [
    null, [], {}, { name: '!!!' }, { name: 'x', mode: 'exec' }, { name: 'x', resolution: '8k' }, { name: 'x', analyze: 'forever' },
    { name: 'x', userAgent: 'a\r\nX-Injected: 1' }, { name: 'x', headers: { Host: 'evil' } }, { name: 'x', headers: { 'Bad Name': 'v' } },
    { name: 'x', headers: { Cookie: 'a\nb' } }, { name: 'x', headers: ['a'] }, { name: 'x', videoBitrate: 5 }, { name: 'x', timeoutSeconds: 9999 },
    { name: 'x', headers: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`X-H${i}`, 'v'])) },
  ];
  for (const b of bad) assert.equal(status(() => profiles.normalize(b)), 400, JSON.stringify(b).slice(0, 60));
});

test('saving, renaming and removing your own profiles', () => {
  const d = { data: {} };
  const made = profiles.save(d, { name: 'Antenna', mode: 'transcode', deinterlace: true });
  assert.equal(made.id, 'antenna');
  assert.equal(status(() => profiles.save(d, { name: 'antenna' })), 409);
  assert.equal(status(() => profiles.save(d, { name: 'Proxy' })), 409, 'not the name of a built-in one either');
  assert.equal(status(() => profiles.save(d, { name: 'Mine' }, 'ffmpeg')), 400, 'built-in profiles are fixed');
  assert.equal(status(() => profiles.save(d, { name: 'Mine' }, 'gone')), 404);
  const renamed = profiles.save(d, { name: 'Roof antenna', mode: 'transcode' }, 'antenna');
  assert.deepEqual(renamed, { id: 'antenna', name: 'Roof antenna', mode: 'transcode' }, 'the id stays, so channels keep their profile');
  assert.equal(profiles.list(d).length, 4);
  assert.equal(status(() => profiles.remove(d, 'proxy')), 400);
  assert.equal(profiles.remove(d, 'antenna'), true);
  assert.equal(profiles.remove(d, 'antenna'), false);
  assert.deepEqual(d.data.iptvProfiles, []);
  // Junk in db.json never becomes a profile
  d.data.iptvProfiles = [null, { id: 'ffmpeg', mode: 'proxy' }, { id: '../x' }, { id: 'ok', name: 'Ok', mode: 'proxy' }];
  assert.deepEqual(profiles.list(d).map((p) => p.id), ['ffmpeg', 'proxy', 'transcode', 'ok']);
  assert.equal(profiles.get(d, 'ffmpeg').mode, 'ffmpeg', 'a built-in one can not be overridden from db.json');
});

// --- what a profile does to FFmpeg ---------------------------------------------

test('a profile sets the request headers, on top of what the playlist asks for', () => {
  const input = { url: 'https://a.example/live.ts', headers: { 'User-Agent': 'FromPlaylist/1', Referer: 'https://playlist.example/', Cookie: 'k=v' } };
  assert.deepEqual(ffmpeg.iptvHeaders(input), input.headers);
  assert.deepEqual(ffmpeg.iptvHeaders(input, { userAgent: 'VLC/3', headers: { referer: 'https://profile.example/', Origin: 'https://o.example' } }),
    { Cookie: 'k=v', referer: 'https://profile.example/', Origin: 'https://o.example', 'User-Agent': 'VLC/3' });
  const args = ffmpeg.iptvArgs(input, 'copy', { profile: { userAgent: 'VLC/3', timeoutSeconds: 40, reconnect: false, analyze: 'fast' } });
  assert.equal(after(args, '-user_agent'), 'VLC/3');
  assert.equal(after(args, '-rw_timeout'), '40000000');
  assert.ok(!args.includes('-reconnect'));
  assert.equal(after(args, '-analyzeduration'), '1000000');
  assert.equal(after(args, '-protocol_whitelist'), 'http,https,tcp,tls,crypto', 'a profile never widens what FFmpeg may open');
  assert.ok(args.indexOf('-analyzeduration') < args.indexOf('-i'));
  const plain = ffmpeg.iptvArgs(input, 'copy', { profile: profiles.get({ data: {} }, 'ffmpeg') });
  assert.deepEqual(plain, ffmpeg.iptvArgs(input, 'copy'), 'the default profile changes nothing');
});

test('a profile shapes the conversion: size, bitrate, deinterlacing', () => {
  const input = { url: 'http://192.168.1.50:5004/auto/v5.1' };
  const args = ffmpeg.iptvArgs(input, 'transcode', { profile: { deinterlace: true, resolution: '1080p', videoBitrate: 6000, audioBitrate: 192 } });
  assert.match(after(args, '-vf'), /^yadif=0:-1:0,scale=1920:1080:/);
  assert.match(after(args, '-vf'), /format=yuv420p$/);
  assert.equal(after(args, '-b:v'), '6000k');
  assert.equal(after(args, '-maxrate'), '6000k');
  assert.equal(after(args, '-b:a'), '192k');
  const source = ffmpeg.iptvArgs(input, 'transcode', { profile: { resolution: 'source' } });
  assert.ok(!/pad=/.test(after(source, '-vf')), 'the picture keeps its own size');
  assert.ok(!source.includes('-b:v'));
  const mp4 = ffmpeg.iptvOutputArgs('transcode', { container: 'mp4', plan: { video: 'transcode', audio: 'transcode' }, profile: { deinterlace: true, audioBitrate: 96 } });
  assert.match(after(mp4, '-vf'), /^yadif/);
  assert.equal(after(mp4, '-b:a'), '96k');
});

test('the dashboard player starts sooner when its quick look found picture and sound', () => {
  const input = { url: 'http://a.example/live.ts' };
  const both = { video: 'copy', audio: 'copy' };
  const quick = ffmpeg.iptvArgs(input, 'copy', { container: 'mp4', plan: both, probed: true });
  assert.equal(after(quick, '-analyzeduration'), '2500000');
  assert.ok(quick.indexOf('-analyzeduration') < quick.indexOf('-i'));
  // Anything the look missed gets FFmpeg's full time to turn up
  assert.ok(!ffmpeg.iptvArgs(input, 'copy', { container: 'mp4', plan: { video: 'copy', audio: 'none' }, probed: true }).includes('-analyzeduration'));
  assert.ok(!ffmpeg.iptvArgs(input, 'transcode', { container: 'mp4', plan: { video: 'transcode', audio: 'transcode' }, probed: false }).includes('-analyzeduration'), 'no look was taken');
  assert.ok(!ffmpeg.iptvArgs(input, 'copy', { plan: both, probed: true }).includes('-analyzeduration'), 'tuners are left alone');
  // A profile's own choice wins
  assert.equal(after(ffmpeg.iptvArgs(input, 'copy', { container: 'mp4', plan: both, probed: true, profile: { analyze: 'long' } }), '-analyzeduration'), '10000000');
});

// --- the proxy relay -------------------------------------------------------------

const tsPacket = (n) => {
  const p = Buffer.alloc(188, n & 0xff);
  p[0] = 0x47;
  return p;
};
const TS = Buffer.concat(Array.from({ length: 400 }, (_, i) => tsPacket(i)));

// Collects what a relay writes, like an HTTP response would
function sink() {
  const { PassThrough } = require('stream');
  const out = new PassThrough();
  const chunks = [];
  out.on('data', (c) => chunks.push(c));
  const ended = new Promise((resolve) => out.once('videoEnd', (code, info) => resolve({ code, info, body: Buffer.concat(chunks) })));
  return { out, ended };
}

test('looksLikeTs knows MPEG-TS from everything else', () => {
  assert.equal(ffmpeg.looksLikeTs(TS), true);
  assert.equal(ffmpeg.looksLikeTs(Buffer.concat([Buffer.from('junk before sync'), TS])), true, 'the stream may start mid-packet');
  assert.equal(ffmpeg.looksLikeTs(Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\n'.repeat(60))), false);
  assert.equal(ffmpeg.looksLikeTs(Buffer.from('<html>' + 'G'.repeat(50) + 'x'.repeat(900) + '</html>')), false);
  assert.equal(ffmpeg.looksLikeTs(Buffer.alloc(100, 0x47)), false, 'too little to tell');
});

test('proxy: MPEG-TS goes through byte for byte, with the profile\'s headers', async () => {
  let got;
  const origin = await serve((req, res) => {
    got = req.headers;
    res.writeHead(200, { 'Content-Type': 'video/mp2t' });
    res.write(TS.subarray(0, 1000)); // in awkward pieces
    setTimeout(() => res.end(TS.subarray(1000)), 30);
  });
  try {
    const { out, ended } = sink();
    ffmpeg.createProxyStream({ url: `${origin.url}/live`, headers: { Referer: 'https://playlist.example/' } }, out, { userAgent: 'VLC/3.0.20', headers: { Origin: 'https://o.example' } });
    const r = await ended;
    assert.equal(r.code, 0);
    assert.equal(Buffer.compare(r.body, TS), 0, 'not a byte changed');
    assert.equal(r.info.bytes, TS.length);
    assert.equal(got['user-agent'], 'VLC/3.0.20');
    assert.equal(got.referer, 'https://playlist.example/');
    assert.equal(got.origin, 'https://o.example');
  } finally {
    await origin.close();
  }
});

test('proxy: anything that is not MPEG-TS is never passed on', async () => {
  const origin = await serve((req, res) => {
    if (req.url === '/hls') return res.end('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n'.repeat(40));
    if (req.url === '/router') return res.end('<html>admin password: hunter2</html>'.repeat(40));
    if (req.url === '/short') return res.end('tiny');
    if (req.url === '/empty') return res.end();
    res.writeHead(403);
    return res.end('no');
  });
  try {
    for (const [url, notTs, why] of [['/hls', true, /not an MPEG-TS/], ['/router', true, /not an MPEG-TS/], ['/short', true, /not an MPEG-TS/], ['/empty', false, /sent nothing/], ['/forbidden', undefined, /HTTP 403/]]) {
      const { out, ended } = sink();
      ffmpeg.createProxyStream({ url: origin.url + url }, out, {});
      const r = await ended;
      assert.equal(r.code, 1, url);
      assert.equal(r.body.length, 0, `${url}: nothing reached the viewer`);
      assert.equal(r.info.notTs, notTs, url);
      assert.match(r.info.stderrTail, why, url);
    }
  } finally {
    await origin.close();
  }
});

test('proxy: a provider that goes quiet is hung up on, and so is a viewer who leaves', async () => {
  const origin = await serve((req, res) => {
    res.writeHead(200);
    res.write(TS); // …and then nothing, for ever
  });
  try {
    const stalled = sink();
    const t0 = Date.now();
    ffmpeg.createProxyStream({ url: `${origin.url}/stall` }, stalled.out, { timeoutSeconds: 1 });
    const r = await stalled.ended;
    assert.equal(r.code, 1);
    assert.match(r.info.stderrTail, /stopped sending/);
    assert.ok(Date.now() - t0 < 5000);
    assert.equal(r.body.length, TS.length, 'what did arrive was passed on');

    const left = sink();
    const proc = ffmpeg.createProxyStream({ url: `${origin.url}/stall` }, left.out, {});
    await new Promise((resolve) => left.out.once('data', resolve));
    proc.kill('SIGTERM');
    assert.equal((await left.ended).code, 0, 'our own hang-up is not a failure');
  } finally {
    await origin.close();
  }
});

// --- the stream endpoint picks the relay by profile -------------------------------

const streamApp = express();
streamApp.use('/stream', require('../src/routes/streamRoute'));
let streamServer;
let streamBase;
test.before(async () => {
  await new Promise((r) => {
    streamServer = streamApp.listen(0, '127.0.0.1', r);
  });
  streamBase = `http://127.0.0.1:${streamServer.address().port}`;
});
test.after(async () => {
  streamServer.closeAllConnections?.();
  await new Promise((r) => streamServer.close(r));
});

let n = 0;
function channel(urls, iptvProfile) {
  const ch = { id: `ch-iptv-p-${++n}`, isLive: true, isIptv: true, iptvProfile, name: 'Test', channelNumber: 2000 + n, enabled: true, settings: {},
    streamUrls: urls.map((url) => ({ url, headers: {} })), cachedVideos: [{ id: 'x', title: 'Test', duration: 0 }] };
  db.data.channels = [ch];
  db.data.settings = { tunerCount: 4 };
  return ch;
}
const get = (url) => new Promise((resolve, reject) => {
  http.get(url, { agent: false }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) }));
    res.on('error', reject);
  }).on('error', reject);
});

test('a tuner on a "proxy" channel gets the provider\'s bytes, and FFmpeg is never started', async () => {
  let hits = 0;
  const origin = await serve((req, res) => {
    hits++;
    res.writeHead(200, { 'Content-Type': 'video/mp2t' });
    res.end(TS); // ends: the relay would reconnect, so the viewer hangs up below
  });
  const real = ffmpeg.createIptvStream;
  let ffmpegStarts = 0;
  ffmpeg.createIptvStream = (...a) => {
    ffmpegStarts++;
    return real(...a);
  };
  try {
    const ch = channel([`${origin.url}/live`], 'proxy');
    const first = await new Promise((resolve, reject) => {
      const req = http.get(`${streamBase}/stream/${ch.id}`, { agent: false }, (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          chunks.push(c);
          size += c.length;
          if (size >= TS.length) {
            resolve({ type: res.headers['content-type'], body: Buffer.concat(chunks).subarray(0, TS.length) });
            req.destroy();
          }
        });
      });
      req.on('error', reject);
    });
    assert.equal(first.type, 'video/MP2T');
    assert.equal(Buffer.compare(first.body, TS), 0);
    assert.equal(ffmpegStarts, 0);
    assert.ok(hits >= 1);
  } finally {
    ffmpeg.createIptvStream = real;
    await origin.close();
  }
});

test('"proxy" falls back to FFmpeg for HLS and for the dashboard player; "transcode" always converts', async () => {
  const calls = [];
  const real = { create: ffmpeg.createIptvStream, proxy: ffmpeg.createProxyStream, probe: ffmpeg.probeIptv };
  ffmpeg.probeIptv = async () => [{ codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p' }, { codec_type: 'audio', codec_name: 'aac' }];
  ffmpeg.createIptvStream = (inp, res, mode, opts) => {
    calls.push(['ffmpeg', mode, opts.container || 'ts', opts.profile.id]);
    setImmediate(() => {
      res.write(Buffer.alloc(3000, 0x61));
      res.emit('videoEnd', 0, { bytes: 3000, elapsedMs: 50, stderrTail: '' });
    });
    return { kill() {} };
  };
  ffmpeg.createProxyStream = (inp, res) => {
    calls.push(['proxy']);
    // What the origin sent was not MPEG-TS
    setImmediate(() => res.emit('videoEnd', 1, { bytes: 0, elapsedMs: 5, stderrTail: 'not an MPEG-TS stream', notTs: true }));
    return { kill() {} };
  };
  const q = quiet();
  try {
    // The dashboard player needs MP4, so a proxy channel goes through FFmpeg there
    let ch = channel(['http://a.example/live'], 'proxy');
    let r = await get(`${streamBase}/stream/${ch.id}?format=mp4`);
    assert.equal(r.type, 'video/mp4');
    assert.deepEqual(calls.splice(0), [['ffmpeg', 'copy', 'mp4', 'proxy']]);

    // An HLS address is a playlist, not a stream of bytes to pass on
    ch = channel(['http://a.example/live.m3u8?token=1'], 'proxy');
    r = await get(`${streamBase}/stream/${ch.id}?format=mp4`);
    assert.deepEqual(calls.splice(0), [['ffmpeg', 'copy', 'mp4', 'proxy']]);

    // Always convert
    ch = channel(['http://a.example/live'], 'transcode');
    r = await get(`${streamBase}/stream/${ch.id}?format=mp4`);
    assert.deepEqual(calls.splice(0), [['ffmpeg', 'transcode', 'mp4', 'transcode']]);

    // A tuner on a proxy channel whose address turns out not to be MPEG-TS:
    // straight to FFmpeg, and remembered for next time
    ch = channel(['http://a.example/surprise'], 'proxy');
    const seen = await new Promise((resolve, reject) => {
      const req = http.get(`${streamBase}/stream/${ch.id}`, { agent: false }, (res) => {
        res.once('data', () => {
          resolve(calls.slice(0, 2).map((c) => c.slice(0, 2)));
          req.destroy();
        });
      });
      req.on('error', reject);
    });
    assert.deepEqual(seen, [['proxy'], ['ffmpeg', 'copy']]);
  } finally {
    q.restore();
    Object.assign(ffmpeg, { createIptvStream: real.create, createProxyStream: real.proxy, probeIptv: real.probe });
  }
});

// --- the API: guide picked by hand, profile of your own ----------------------------

let api;
let base;
test.before(async () => {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/channels', require('../src/routes/channelsRoute'));
  app.use('/api/iptv', require('../src/routes/iptvRoute'));
  await new Promise((r) => {
    api = app.listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${api.address().port}/api`;
});
test.after(async () => {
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

test('API: map a channel to a guide by hand, give it a profile of your own', async () => {
  write('named.m3u', NAMED_M3U);
  write('national.xml', NATIONAL_GUIDE());
  const saved = await silently(() => call('POST', '/iptv/sources', { config: { name: 'Named', iptv: 'named.m3u', epg: 'national.xml' } }));
  assert.equal(saved.status, 200);

  const before = await call('GET', '/iptv/sources/named/channels');
  assert.equal(before.status, 200);
  assert.equal(before.data.channels.find((c) => c.name === 'USA  LOCAL 9').guide, null);
  const found = await call('GET', '/iptv/sources/named/guide?q=kcal');
  assert.deepEqual(found.data.channels, [{ id: 'KCAL.us', name: 'US - KCAL 9 Los Angeles' }]);

  // A profile of our own
  const made = await silently(() => call('POST', '/iptv/profiles', { profile: { name: 'Antenna', mode: 'transcode', deinterlace: true, userAgent: 'VLC/3.0.20', headers: { Origin: 'https://tv.example' } } }));
  assert.equal(made.status, 200);
  assert.equal(made.data.id, 'antenna');
  assert.deepEqual(made.data.profiles.map((p) => p.id), ['ffmpeg', 'proxy', 'transcode', 'antenna']);
  assert.deepEqual(db.data.iptvProfiles, [{ id: 'antenna', name: 'Antenna', mode: 'transcode', userAgent: 'VLC/3.0.20', headers: { Origin: 'https://tv.example' }, deinterlace: true }]);
  assert.equal((await call('POST', '/iptv/profiles', { profile: { name: 'Antenna' } })).status, 409);
  assert.equal((await call('POST', '/iptv/profiles', { id: 'ffmpeg', profile: { name: 'Mine' } })).status, 400, 'built-in profiles are fixed');
  assert.equal((await call('POST', '/iptv/profiles', { profile: { name: 'Bad', mode: 'exec' } })).status, 400);
  assert.equal((await call('POST', '/iptv/profiles', { profile: { name: 'Bad', headers: { Host: 'x' } } })).status, 400);
  assert.equal((await call('POST', '/iptv/profiles', { profile: { name: 'Bad', userAgent: 'a\r\nX-Injected: 1' } })).status, 400);
  const renamed = await silently(() => call('POST', '/iptv/profiles', { id: 'antenna', profile: { name: 'Roof antenna', mode: 'transcode', deinterlace: true } }));
  assert.equal(renamed.data.profiles[3].name, 'Roof antenna');
  assert.equal(renamed.data.profiles[3].id, 'antenna', 'the id stays, so channels keep their profile');

  // Save the mapping and the profile choice on the source
  const cfg = { ...saved.data.sources[0].config, epgMap: { 'name:usa-local-9': 'KCAL.us' }, profiles: { 'name:usa-local-9': 'antenna' } };
  const mapped = await silently(() => call('POST', '/iptv/sources', { id: 'named', config: cfg }));
  assert.equal(mapped.status, 200);
  const after = (await call('GET', '/iptv/sources/named/channels')).data.channels.find((c) => c.name === 'USA  LOCAL 9');
  assert.deepEqual(after.guide, { id: 'KCAL.us', name: 'US - KCAL 9 Los Angeles', how: 'manual', programmes: 1 });
  assert.equal(after.profile, 'antenna');
  const ch = db.data.channels.find((c) => c.name === 'USA  LOCAL 9');
  assert.equal(ch.iptvProfile, 'antenna');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'named.json'), 'utf8')).epgMap['name:usa-local-9'], 'KCAL.us', 'it is in the source file, like everything else');
  const np = (await call('GET', '/channels/nowplaying')).data.find((c) => c.name === 'USA  LOCAL 9');
  assert.equal(np.nowPlaying.title, 'KCAL News', 'the dashboard shows what is on');

  // A source can't name a profile that isn't there
  assert.equal((await call('POST', '/iptv/sources', { id: 'named', config: { ...cfg, profile: 'gone' } })).status, 400);

  // Removing the profile: the channel falls back to the default
  assert.equal((await silently(() => call('DELETE', '/iptv/profiles/antenna'))).status, 200);
  assert.equal((await call('DELETE', '/iptv/profiles/antenna')).status, 404);
  assert.equal((await call('DELETE', '/iptv/profiles/proxy')).status, 400);
  assert.equal(require('../src/iptv/profiles').get(db, ch.iptvProfile).id, 'ffmpeg');
  assert.equal((await call('GET', '/iptv/sources/nope/channels')).status, 404);
  assert.equal((await call('GET', '/iptv/sources/Bad%20Id/guide?q=x')).status, 400);
  await silently(() => call('DELETE', '/iptv/sources/named'));
});

test('API: the profile and channel-list calls need admin rights', async () => {
  for (const [method, url] of [['GET', '/iptv/profiles'], ['POST', '/iptv/profiles'], ['DELETE', '/iptv/profiles/x'], ['GET', '/iptv/sources/x/channels'], ['GET', '/iptv/sources/x/guide?q=a']]) {
    const res = await call(method, url, method === 'POST' ? {} : undefined, { 'X-Forwarded-For': '203.0.113.9' });
    assert.equal(res.status, 403, `${method} ${url}`);
  }
});

