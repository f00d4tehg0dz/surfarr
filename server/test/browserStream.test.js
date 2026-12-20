'use strict';

// IPTV channels in the dashboard's own player: the server hands the channel
// out as fragmented MP4 (/stream/<id>?format=mp4), passing through what a
// browser can play and converting the rest.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const express = require('express');
const { stubDb, tmpDir, serve, quiet, ffmpegReaches } = require('./helpers');

process.env.PLUGINS_DIR = tmpDir();
process.env.COMMERCIALS_DIR = tmpDir();

const db = stubDb({ channels: [] });
const config = require('../src/config');
const ffmpeg = require('../src/streaming/ffmpeg');

const hasFfmpeg = spawnSync(config.ffmpegPath, ['-version']).status === 0 && spawnSync(config.ffprobePath, ['-version']).status === 0;
const needsFfmpeg = { skip: hasFfmpeg ? false : 'ffmpeg / ffprobe are not installed' };

// --- what gets passed through, what gets converted ----------------------------

const v = (codec_name, pix_fmt) => ({ codec_type: 'video', codec_name, pix_fmt });
const a = (codec_name) => ({ codec_type: 'audio', codec_name });

test('a browser gets H.264 and AAC as they are, anything else converted', () => {
  assert.deepEqual(ffmpeg.browserPlan([v('h264', 'yuv420p'), a('aac')]), { video: 'copy', audio: 'copy' });
  assert.deepEqual(ffmpeg.browserPlan([a('aac'), v('h264', 'yuvj420p')]), { video: 'copy', audio: 'copy' });
  assert.deepEqual(ffmpeg.browserPlan([v('h264', 'yuv420p'), a('ac3')]), { video: 'copy', audio: 'transcode' });
  assert.deepEqual(ffmpeg.browserPlan([v('h264', 'yuv420p'), a('mp2')]), { video: 'copy', audio: 'transcode' });
  assert.deepEqual(ffmpeg.browserPlan([v('hevc', 'yuv420p'), a('aac')]), { video: 'transcode', audio: 'copy' });
  assert.deepEqual(ffmpeg.browserPlan([v('mpeg2video', 'yuv420p'), a('mp2')]), { video: 'transcode', audio: 'transcode' });
  assert.deepEqual(ffmpeg.browserPlan([v('h264', 'yuv422p10le'), a('aac')]), { video: 'transcode', audio: 'copy' }, '10-bit H.264 does not play in a browser');
  assert.deepEqual(ffmpeg.browserPlan([a('aac')]), { video: 'none', audio: 'copy' }, 'a radio channel');
  // Joined between keyframes: the look saw H.264 but none of its details.
  // That can't be passed through (the MP4 can't be started), so it is converted.
  assert.deepEqual(ffmpeg.browserPlan([{ codec_type: 'video', codec_name: 'h264' }, a('aac')]), { video: 'transcode', audio: 'copy' });
  assert.deepEqual(ffmpeg.browserPlan([v('h264', 'yuv420p')]), { video: 'copy', audio: 'none' });
  assert.deepEqual(ffmpeg.browserPlan([v('h264', 'yuv420p'), { codec_type: 'data', codec_name: 'timed_id3' }, a('aac')]), { video: 'copy', audio: 'copy' });
  for (const unknown of [null, undefined, [], 'nope']) {
    assert.deepEqual(ffmpeg.browserPlan(unknown), { video: 'transcode', audio: 'transcode' }, 'no answer from the probe: convert both, that always plays');
  }
});

const input = { url: 'https://a.example/live/one.m3u8', headers: { 'User-Agent': 'TestTV/1.0', Referer: 'https://tv.example/' } };
const after = (args, flag) => args[args.indexOf(flag) + 1];

test('a look that ended before a keyframe is not taken for a full one', () => {
  assert.equal(ffmpeg.sawPicture([v('h264', 'yuv420p'), a('aac')]), true);
  assert.equal(ffmpeg.sawPicture([{ codec_type: 'video', codec_name: 'h264' }, a('aac')]), false);
  assert.equal(ffmpeg.sawPicture([a('aac')]), true, 'radio: there is no picture to wait for');
  for (const nothing of [null, undefined, [], 'x']) assert.equal(ffmpeg.sawPicture(nothing), false);
  // With the details missing FFmpeg takes its own full look, not the short one
  const input = { url: 'https://provider.example/live/1.ts' };
  const plan = { video: 'transcode', audio: 'copy' };
  assert.equal(ffmpeg.iptvArgs(input, 'copy', { container: 'mp4', plan, probed: false }).includes('-analyzeduration'), false);
  assert.equal(ffmpeg.iptvArgs(input, 'copy', { container: 'mp4', plan, probed: true }).includes('-analyzeduration'), true);
});

test('what a decoder says while it waits for a keyframe is told apart from a real fault', () => {
  const waiting = [
    '[h264 @ 0x7f4b79787fc0] non-existing PPS 0 referenced',
    '    Last message repeated 1 times',
    '[h264 @ 0x7f4b79787fc0] no frame!',
    '[h264 @ 0x7f8ea7be1fc0] non-existing SPS 0 referenced in buffering period',
    '[h264 @ 0x55d0] decode_slice_header error',
    '[h264 @ 0x55d0] mmco: unref short failure',
    '[h264 @ 0x55d0] reference picture missing during reorder',
    '[h264 @ 0x55d0] Missing reference picture, default is 0',
    '[h264 @ 0x55d0] concealing 3600 DC, 3600 AC, 3600 MV errors in P frame',
  ];
  for (const line of waiting) assert.equal(ffmpeg.KEYFRAME_WAIT_RE.test(line), true, line);
  const faults = [
    '[http @ 0x55d0] HTTP error 404 Not Found',
    'https://provider.example/live/1.ts: Server returned 403 Forbidden (access denied)',
    '[tcp @ 0x55d0] Connection to tcp://provider.example:80 failed: Connection refused',
    'Error opening input file https://provider.example/live/1.ts.',
    '[in#0 @ 0x55d0] Error opening input: Invalid data found when processing input',
    '[out#0/mp4 @ 0x55d0] Error writing trailer: Broken pipe',
    'Conversion failed!',
  ];
  for (const line of faults) assert.equal(ffmpeg.KEYFRAME_WAIT_RE.test(line), false, line);
});

test('tuners still get MPEG-TS, exactly as before', () => {
  const copy = ffmpeg.iptvArgs(input, 'copy');
  assert.deepEqual(copy.slice(0, 4), ['-hide_banner', '-nostdin', '-loglevel', 'error']);
  assert.equal(after(copy, '-protocol_whitelist'), 'http,https,tcp,tls,crypto');
  assert.equal(after(copy, '-user_agent'), 'TestTV/1.0');
  assert.equal(after(copy, '-headers'), 'Referer: https://tv.example/\r\n');
  assert.equal(after(copy, '-live_start_index'), '-3');
  assert.ok(copy.indexOf('-i') > copy.indexOf('-protocol_whitelist'), 'the whitelist comes before the input');
  assert.deepEqual(copy.slice(copy.indexOf('-i')), ['-i', input.url, '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn', '-c:v', 'copy', '-c:a', 'copy',
    '-fflags', '+genpts', '-avoid_negative_ts', 'make_zero', '-max_muxing_queue_size', '1024', '-f', 'mpegts', '-muxdelay', '0', '-muxpreload', '0', 'pipe:1']);
  const transcode = ffmpeg.iptvArgs({ url: 'http://a.example/x.ts' }, 'transcode');
  assert.equal(after(transcode, '-c:v'), 'libx264');
  assert.equal(after(transcode, '-f'), 'mpegts');
  assert.ok(!transcode.includes('-live_start_index') && !transcode.includes('-headers') && !transcode.includes('-user_agent'));
  assert.deepEqual(ffmpeg.iptvArgs(input, 'copy', {}), copy);
});

test('the browser gets fragmented MP4', () => {
  const mp4 = (mode, plan) => ffmpeg.iptvOutputArgs(mode, { container: 'mp4', plan });
  const pass = mp4('copy', { video: 'copy', audio: 'copy' });
  assert.deepEqual(pass, ['-c:v', 'copy', '-c:a', 'copy', '-bsf:a', 'aac_adtstoasc', '-fflags', '+genpts', '-avoid_negative_ts', 'make_zero',
    '-max_muxing_queue_size', '1024', '-movflags', '+frag_keyframe+empty_moov+delay_moov+default_base_moof', '-f', 'mp4', 'pipe:1']);

  const audioOnly = mp4('copy', { video: 'copy', audio: 'transcode' });
  assert.equal(after(audioOnly, '-c:v'), 'copy');
  assert.equal(after(audioOnly, '-c:a'), 'aac');
  assert.ok(!audioOnly.includes('-bsf:a'), 'the ADTS filter is only for AAC that is passed through');

  const videoOnly = mp4('copy', { video: 'transcode', audio: 'copy' });
  assert.equal(after(videoOnly, '-c:v'), 'libx264');
  assert.match(after(videoOnly, '-vf'), /format=yuv420p$/);
  assert.equal(after(videoOnly, '-force_key_frames'), 'expr:gte(t,n_forced*2)');
  assert.equal(after(videoOnly, '-c:a'), 'copy');

  // "none" only means the quick look saw none. Nothing is switched off on
  // that word: a picture or sound that turns up late is converted.
  const radio = mp4('copy', { video: 'none', audio: 'copy' });
  assert.ok(!radio.includes('-vn') && !radio.includes('-an'));
  assert.equal(after(radio, '-c:v'), 'libx264');
  assert.equal(after(radio, '-frag_duration'), '2000000', 'no keyframes to cut on, so cut on time');
  const silent = mp4('copy', { video: 'copy', audio: 'none' });
  assert.ok(!silent.includes('-an'), 'sound the probe missed is still let through');
  assert.equal(after(silent, '-c:a'), 'aac');

  // The fallback after a pass-through that would not play
  const forced = mp4('transcode', { video: 'copy', audio: 'copy' });
  assert.equal(after(forced, '-c:v'), 'libx264');
  assert.equal(after(forced, '-c:a'), 'aac');
  assert.equal(after(mp4('transcode', { video: 'none', audio: 'copy' }), '-frag_duration'), '2000000', 'a radio channel still cuts on time');
  assert.equal(after(mp4('copy', undefined), '-c:v'), 'libx264', 'no plan: convert');

  const whole = ffmpeg.iptvArgs(input, 'copy', { container: 'mp4', plan: { video: 'copy', audio: 'copy' } });
  assert.equal(after(whole, '-protocol_whitelist'), 'http,https,tcp,tls,crypto', 'the browser stream is fenced in the same way');
  assert.equal(after(whole, '-f'), 'mp4');
});

// --- real FFmpeg: is what comes out really playable MP4? ----------------------

let media;
const make = (name, codecs) => {
  const out = path.join(media, name);
  const r = spawnSync(config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-t', '4', ...codecs, '-f', 'mpegts', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return out;
};
const probe = (file) => JSON.parse(spawnSync(config.ffprobePath, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,pix_fmt', '-of', 'json', file], { encoding: 'utf8' }).stdout).streams;
// Top-level MP4 boxes, in order
function boxes(buf) {
  const out = [];
  for (let at = 0; at + 8 <= buf.length; ) {
    const size = buf.readUInt32BE(at);
    out.push(buf.toString('latin1', at + 4, at + 8));
    if (size < 8) break;
    at += size;
  }
  return out;
}
// How many bytes of AAC decoder settings (AudioSpecificConfig) the MP4's
// header carries. 0 = a sound track a browser can't decode.
function aacConfigBytes(buf) {
  const at = buf.indexOf('esds', 0, 'latin1');
  if (at < 0) return 0;
  let p = at + 8; // box type + version/flags
  const descriptor = () => {
    const tag = buf[p++];
    let len = 0;
    for (let i = 0; i < 4; i++) {
      const b = buf[p++];
      len = (len << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return { tag, len };
  };
  if (descriptor().tag !== 0x03) return 0; // ES_Descriptor
  p += 3;
  if (descriptor().tag !== 0x04) return 0; // DecoderConfigDescriptor
  p += 13;
  const info = descriptor(); // DecoderSpecificInfo
  return info.tag === 0x05 ? info.len : 0;
}
function toMp4(file) {
  const plan = ffmpeg.browserPlan(probe(file));
  const r = spawnSync(config.ffmpegPath, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', file, '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn',
    ...ffmpeg.iptvOutputArgs('copy', { container: 'mp4', plan })], { maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, String(r.stderr));
  const out = path.join(media, `${path.basename(file)}.mp4`);
  fs.writeFileSync(out, r.stdout);
  return { plan, bytes: r.stdout, streams: probe(out) };
}

test.before(() => {
  if (hasFfmpeg) media = tmpDir();
});

test('H.264 + AAC is passed through into MP4 a browser can play as it arrives', needsFfmpeg, () => {
  const ts = make('h264.ts', ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac']);
  const { plan, bytes, streams } = toMp4(ts);
  assert.deepEqual(plan, { video: 'copy', audio: 'copy' });
  const order = boxes(bytes);
  assert.deepEqual(order.slice(0, 2), ['ftyp', 'moov'], 'the header comes first, before any video');
  // The bug this guards: sound passed through from MPEG-TS arrived in an MP4
  // whose header had no AAC decoder settings, and browsers played it silent.
  assert.ok(aacConfigBytes(bytes) >= 2, 'the sound track says how to decode it');
  assert.ok(order.filter((b) => b === 'moof').length >= 3, `one fragment per keyframe (${order.join(' ')})`);
  assert.equal(order.includes('mfra'), true);
  assert.deepEqual(streams.map((s) => s.codec_name).sort(), ['aac', 'h264']);
});

test('MPEG-2 + MP2 (old-style broadcast) is converted to H.264 + AAC', needsFfmpeg, () => {
  const ts = make('mpeg2.ts', ['-c:v', 'mpeg2video', '-c:a', 'mp2']);
  const { plan, bytes, streams } = toMp4(ts);
  assert.deepEqual(plan, { video: 'transcode', audio: 'transcode' });
  assert.deepEqual(boxes(bytes).slice(0, 2), ['ftyp', 'moov']);
  assert.deepEqual(streams.map((s) => s.codec_name).sort(), ['aac', 'h264']);
  assert.equal(streams.find((s) => s.codec_type === 'video').pix_fmt, 'yuv420p');
});

test('H.264 with AC-3 sound keeps the picture and converts the sound', needsFfmpeg, () => {
  const ts = make('ac3.ts', ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'ac3']);
  const { plan, streams } = toMp4(ts);
  assert.deepEqual(plan, { video: 'copy', audio: 'transcode' });
  assert.deepEqual(streams.map((s) => s.codec_name).sort(), ['aac', 'h264']);
});

// --- the stream endpoint, with FFmpeg and the probe stood in for --------------

const streamManager = require('../src/streaming/streamManager');
const app = express();
app.use('/stream', require('../src/routes/streamRoute'));
app.use('/api/channels', require('../src/routes/channelsRoute'));
let server;
let base;
test.before(async () => {
  await new Promise((r) => {
    server = app.listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});

const real = { create: ffmpeg.createIptvStream, probe: ffmpeg.probeIptv };
const H264 = [v('h264', 'yuv420p'), a('aac')];

// Every request on its own connection: a kept-alive one that the server has
// meanwhile closed would fail the next test with ECONNRESET.
const fresh = { agent: false };

// script: url → { bytes, code, elapsedMs }   probes: url → streams | null
async function tune(id, query, script, probes = {}) {
  const calls = [];
  ffmpeg.probeIptv = async (inp) => (inp.url in probes ? probes[inp.url] : H264);
  ffmpeg.createIptvStream = (inp, res, mode, opts) => {
    calls.push({ url: inp.url, mode, opts });
    const s = script[inp.url] || { bytes: 0, code: 1 };
    setImmediate(() => {
      if (s.bytes) res.write(Buffer.alloc(s.bytes, 0x61));
      res.emit('videoEnd', s.code ?? 0, { bytes: s.bytes, elapsedMs: s.elapsedMs ?? 100, stderrTail: s.bytes ? '' : 'Server returned 404 Not Found' });
    });
    return { kill() {} };
  };
  const q = quiet();
  try {
    const res = await new Promise((resolve, reject) => {
      http.get(`${base}/stream/${id}${query}`, fresh, (r) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c));
        r.on('end', () => resolve({ status: r.statusCode, type: r.headers['content-type'], body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    return { ...res, calls, log: q.lines };
  } finally {
    q.restore();
    ffmpeg.createIptvStream = real.create;
    ffmpeg.probeIptv = real.probe;
  }
}

let n = 0;
const channel = (urls) => {
  const ch = { id: `ch-iptv-tv-${++n}`, isLive: true, isIptv: true, enabled: true, name: 'Test', channelNumber: 1000 + n, settings: {}, category: 'News',
    streamUrls: urls.map((url) => ({ url })), cachedVideos: [{ id: 'iptv:x', duration: 0 }] };
  db.data.channels = [ch];
  return ch;
};

test('?format=mp4 plays an IPTV channel as MP4', async () => {
  const ch = channel(['http://a.example/one.ts']);
  const r = await tune(ch.id, '?format=mp4', { 'http://a.example/one.ts': { bytes: 5000 } });
  assert.equal(r.status, 200);
  assert.equal(r.type, 'video/mp4');
  assert.equal(r.body.length, 5000);
  assert.equal(r.calls.length, 1, 'one FFmpeg, and when it ends so does the response: a second MP4 can not be glued on');
  assert.equal(r.calls[0].mode, 'copy');
  assert.equal(r.calls[0].opts.container, 'mp4');
  assert.deepEqual(r.calls[0].opts.plan, { video: 'copy', audio: 'copy' });
  assert.equal(r.calls[0].opts.profile.id, 'ffmpeg', 'the default stream profile');
});

test('without ?format a tuner still gets MPEG-TS from the same channel', async () => {
  const ch = channel(['http://a.example/one.ts']);
  const calls = [];
  ffmpeg.createIptvStream = (inp, res, mode, opts) => {
    calls.push({ mode, opts });
    return { kill() {} }; // a live stream: it does not end by itself
  };
  ffmpeg.probeIptv = async () => {
    throw new Error('a tuner stream is never probed');
  };
  try {
    const type = await new Promise((resolve, reject) => {
      const req = http.get(`${base}/stream/${ch.id}`, fresh, (res) => {
        resolve(res.headers['content-type']); // headers arrive at once, before any video
        req.destroy();
      });
      req.on('error', reject);
    });
    assert.equal(type, 'video/MP2T');
    assert.deepEqual(calls.map((c) => [c.mode, c.opts.container, c.opts.profile.id]), [['copy', undefined, 'ffmpeg']]);
  } finally {
    ffmpeg.createIptvStream = real.create;
    ffmpeg.probeIptv = real.probe;
  }
});

test('a channel that needs converting is converted for the browser', async () => {
  const ch = channel(['http://a.example/mpeg2.ts']);
  const r = await tune(ch.id, '?format=mp4', { 'http://a.example/mpeg2.ts': { bytes: 100 } }, { 'http://a.example/mpeg2.ts': [v('mpeg2video', 'yuv420p'), a('ac3')] });
  assert.deepEqual(r.calls[0].opts.plan, { video: 'transcode', audio: 'transcode' });
  assert.equal(r.calls[0].mode, 'transcode');
  const blind = channel(['http://a.example/unknown.ts']);
  const b = await tune(blind.id, '?format=mp4', { 'http://a.example/unknown.ts': { bytes: 100 } }, { 'http://a.example/unknown.ts': null });
  assert.deepEqual(b.calls[0].opts.plan, { video: 'transcode', audio: 'transcode' }, 'the probe said nothing: convert, that always plays');
});

test('the first address is dead: the browser gets the backup', async () => {
  const ch = channel(['http://a.example/dead.ts', 'http://b.example/ok.ts']);
  const r = await tune(ch.id, '?format=mp4', { 'http://b.example/ok.ts': { bytes: 4000 } });
  assert.equal(r.status, 200);
  assert.equal(r.type, 'video/mp4');
  assert.equal(r.body.length, 4000);
  assert.deepEqual(r.calls.map((c) => c.url), ['http://a.example/dead.ts', 'http://b.example/ok.ts']);
});

test('nothing answers: a clean error for the player, after a few tries', async () => {
  const ch = channel(['http://a.example/dead.ts', 'http://b.example/dead.ts']);
  const r = await tune(ch.id, '?format=mp4', {});
  assert.equal(r.status, 503);
  assert.match(r.type, /json/);
  assert.match(JSON.parse(r.body).error, /not answering/);
  assert.equal(r.calls.length, 3, 'each address, then one more go: a browser is waiting');
});

test('a pass-through that dies young is converted on the next tune', async () => {
  const ch = channel(['http://a.example/odd.ts']);
  const first = await tune(ch.id, '?format=mp4', { 'http://a.example/odd.ts': { bytes: 900, code: 1 } });
  assert.equal(first.calls[0].mode, 'copy');
  assert.equal(first.body.length, 900);
  const second = await tune(ch.id, '?format=mp4', { 'http://a.example/odd.ts': { bytes: 900 } });
  assert.equal(second.calls[0].mode, 'transcode');
  assert.deepEqual(second.calls[0].opts.plan, { video: 'transcode', audio: 'transcode' });
});

test('the dashboard is told to play an IPTV channel from the stream endpoint', async () => {
  const ch = channel(['http://user:pw@a.example/one.ts?token=SECRET']);
  const list = await (await fetch(`${base}/api/channels/nowplaying`)).json();
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].nowPlaying, { videoId: `iptv:${ch.id}`, title: 'Test', seekSeconds: 0, duration: 0, isLive: true });
  // With a guide, the dashboard shows what is on instead of the channel's name
  const iptvSources = require('../src/iptv/iptvSources');
  const now = Date.now();
  ch.iptvSource = 'tv';
  ch.iptvKey = 'name:test';
  iptvSources._guides.set('tv', { programmes: new Map([['name:test', [{ start: now - 60000, stop: now + 60000, title: 'The News', desc: 'Tonight', icon: '' }]]]), matched: new Map(), channels: [], errors: [] });
  try {
    const np = (await (await fetch(`${base}/api/channels/nowplaying`)).json())[0].nowPlaying;
    assert.equal(np.title, 'The News');
    assert.deepEqual(np.programme, { title: 'The News', desc: 'Tonight', start: now - 60000, stop: now + 60000 });
    assert.equal(np.videoId, `iptv:${ch.id}`);
  } finally {
    iptvSources._guides.clear();
  }
  assert.equal(list[0].isIptv, true);
  assert.ok(!JSON.stringify(list).includes('SECRET'));
});

// --- the whole way, with real FFmpeg (needs FFmpeg to reach a local server) ---

test('a real H.264 channel reaches the browser as MP4', needsFfmpeg, async (t) => {
  const ts = make('relay.ts', ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac']);
  const origin = await serve((req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp2t' });
    fs.createReadStream(ts).pipe(res);
  });
  try {
    const reach = await ffmpegReaches(config.ffmpegPath, `${origin.url}/relay.ts`);
    if (!reach.ok) {
      t.skip(`ffmpeg can't open a local socket here (${reach.why})`);
      return;
    }
    const ch = channel([`${origin.url}/relay.ts`]);
    const q = quiet();
    let res;
    try {
      res = await new Promise((resolve, reject) => {
        http.get(`${base}/stream/${ch.id}?format=mp4`, fresh, (r) => {
          const chunks = [];
          r.on('data', (c) => chunks.push(c));
          r.on('end', () => resolve({ status: r.statusCode, type: r.headers['content-type'], body: Buffer.concat(chunks) }));
        }).on('error', reject);
      });
    } finally {
      q.restore();
    }
    assert.equal(res.status, 200);
    assert.equal(res.type, 'video/mp4');
    const order = boxes(res.body);
    assert.deepEqual(order.slice(0, 2), ['ftyp', 'moov']);
    assert.ok(order.includes('moof'));
    const out = path.join(media, 'relayed.mp4');
    fs.writeFileSync(out, res.body);
    assert.deepEqual(probe(out).map((s) => s.codec_name).sort(), ['aac', 'h264'], 'passed through, not converted');
    assert.equal(streamManager.getActiveStreamCount(), 0, 'the tuner is free again');
  } finally {
    await origin.close();
  }
});

// The report this came from: a provider channel that sat on "Connecting to
// the channel…" with the log full of "non-existing PPS 0 referenced". A
// provider hands the stream over from wherever it is; this one's keyframes
// are far apart, so both the quick look and the pass-through that followed
// gave up before one arrived.
test('a channel joined long before its next keyframe still reaches the browser', { ...needsFfmpeg, timeout: 60000 }, async (t) => {
  const ts = path.join(media, 'longgop.ts');
  const made = spawnSync(config.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-t', '7', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '100', '-keyint_min', '100', '-sc_threshold', '0', '-b:v', '600k', '-c:a', 'aac', '-f', 'mpegts', ts], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const data = fs.readFileSync(ts);
  const perSecond = data.length / 7;
  let connections = 0;
  // Every viewer is let in 0.3 seconds after the first keyframe, at the speed
  // the channel plays: the next keyframe is 3.7 seconds away.
  const origin = await serve((req, res) => {
    connections++;
    res.writeHead(200, { 'Content-Type': 'video/mp2t' });
    let at = Math.floor((0.3 * perSecond) / 188) * 188;
    const step = Math.max(188, Math.floor(perSecond / 20 / 188) * 188);
    const timer = setInterval(() => {
      if (at >= data.length) { clearInterval(timer); res.end(); return; }
      res.write(data.subarray(at, at + step));
      at += step;
    }, 50);
    res.on('close', () => clearInterval(timer));
  });
  try {
    const reach = await ffmpegReaches(config.ffmpegPath, `${origin.url}/reach.ts`);
    if (!reach.ok) {
      t.skip(`ffmpeg can't open a local socket here (${reach.why})`);
      return;
    }
    connections = 0;
    const ch = channel([`${origin.url}/longgop.ts`]);
    const q = quiet();
    let res;
    try {
      res = await new Promise((resolve, reject) => {
        http.get(`${base}/stream/${ch.id}?format=mp4`, fresh, (r) => {
          const chunks = [];
          r.on('data', (c) => chunks.push(c));
          r.on('end', () => resolve({ status: r.statusCode, type: r.headers['content-type'], body: Buffer.concat(chunks) }));
        }).on('error', reject);
      });
    } finally {
      q.restore();
    }
    assert.equal(res.status, 200, 'it used to end in "This channel is not answering right now"');
    assert.equal(res.type, 'video/mp4');
    assert.deepEqual(boxes(res.body).slice(0, 2), ['ftyp', 'moov']);
    const out = path.join(media, 'longgop.mp4');
    fs.writeFileSync(out, res.body);
    assert.deepEqual(probe(out).map((s) => [s.codec_name, s.pix_fmt || '']).sort(), [['aac', ''], ['h264', 'yuv420p']]);
    assert.equal(connections, 2, 'one look and one relay: no pass-through that fails first, no third connection to the provider');
    const log = q.lines.join('\n');
    assert.match(log, /joined between keyframes/);
    assert.match(log, /\[FFmpeg\] Joined the stream between keyframes/);
    assert.equal(/non-existing PPS|no frame!/.test(log), false, 'the decoder\'s waiting is one line in the log, not hundreds');
    assert.equal(streamManager.getActiveStreamCount(), 0, 'the tuner is free again');
  } finally {
    await origin.close();
  }
});
