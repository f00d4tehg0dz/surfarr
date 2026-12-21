'use strict';

// Streaming: the order a scheduled channel plays things in (breaks), and the
// IPTV relay with real FFmpeg against a local HTTP server (skipped when
// FFmpeg is not installed).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const { spawnSync } = require('child_process');
const express = require('express');
const { stubDb, tmpDir, serve, quiet, video, ffmpegReaches } = require('./helpers');

process.env.PLUGINS_DIR = tmpDir();
process.env.COMMERCIALS_DIR = tmpDir();

const EPOCH = Date.UTC(2024, 0, 1);
const db = stubDb({ startEpoch: EPOCH, channels: [] });

const config = require('../src/config');
const ffmpeg = require('../src/streaming/ffmpeg');
const ytdlp = require('../src/streaming/ytdlp');
const streamManager = require('../src/streaming/streamManager');

const hasFfmpeg = spawnSync(config.ffmpegPath, ['-version']).status === 0;
const needsFfmpeg = { skip: hasFfmpeg ? false : 'ffmpeg is not installed' };

// --- breaks ------------------------------------------------------------------

function fakeResponse() {
  const res = new EventEmitter();
  res.headers = {};
  res.setHeader = (k, v) => (res.headers[k] = v);
  res.flushHeaders = () => {};
  res.status = (code) => ((res.statusCode = code), res);
  res.json = (body) => ((res.body = body), res.emit('close'), res);
  res.end = () => res.emit('close');
  res.write = () => true;
  return res;
}

// Play a channel with yt-dlp and FFmpeg replaced: returns the ids in the
// order they were sent to FFmpeg.
async function playOrder(channel, { stopAfter, resolve }) {
  const saved = { resolve: ytdlp.resolveYouTubeUrl, create: ffmpeg.createStream };
  const played = [];
  const res = fakeResponse();
  ytdlp.resolveYouTubeUrl = async (id) => (resolve ? resolve(id) : { id });
  ffmpeg.createStream = (resolved, seek, out) => {
    played.push(resolved.id);
    if (played.length >= stopAfter) setImmediate(() => out.emit('close'));
    else setImmediate(() => out.emit('videoEnd', 0, { bytes: 5e6, elapsedMs: 60000, stderrTail: '' }));
    return { kill() {} };
  };
  db.data.channels = [channel];
  const q = quiet();
  try {
    const closed = new Promise((r) => res.once('close', r));
    await streamManager.startChannelStream(channel.id, res);
    await closed;
  } finally {
    q.restore();
    ytdlp.resolveYouTubeUrl = saved.resolve;
    ffmpeg.createStream = saved.create;
  }
  return { played, res, log: q.lines };
}

const shows = () => Array.from({ length: 6 }, (_, i) => video(`show${i}`, 1200));
const kind = (id) => (id.startsWith('show') ? 'show' : id.startsWith('bump') ? 'bumper' : 'ad');
// Tuning in lands mid-programme (no break first) except on the exact second
// one starts, so compare from the first programme on.
const fromFirstShow = (ids) => ids.slice(ids.findIndex((id) => kind(id) === 'show')).map(kind);

test('issue #13: bumper, commercials, bumper between programmes', async () => {
  const channel = {
    id: 'ch-plugin-mtv', isPlugin: true, enabled: true, settings: { includeCommercials: true },
    pluginConfig: { breaksEnabled: true },
    cachedVideos: shows(),
    breakPool: {
      commercials: Array.from({ length: 12 }, (_, i) => ({ id: `ad${i}`, duration: 30 })),
      bumpers: [{ id: 'bump0', duration: 10 }, { id: 'bump1', duration: 10 }],
    },
  };
  // 30 items: enough for three programmes even when tuning in lands in a
  // programme's last ten seconds, where the channel skips to the next one and
  // opens with its break (7 + 1 + 7 + 1 + 7 + 1 = 24). With 22, that tune-in
  // left room for two, and the test failed about one run in a hundred.
  const { played } = await playOrder(channel, { stopAfter: 30 });
  const kinds = fromFirstShow(played);
  // Split what followed into the runs between programmes
  const breaks = kinds.slice(1).join(' ').split('show').map((s) => s.trim()).filter(Boolean);
  assert.ok(breaks.length >= 2);
  for (const b of breaks.slice(0, -1)) {
    assert.match(b, /^bumper( ad){5} bumper$/, `a break is bumper, five 30 second ads (150 s), bumper — got "${b}"`);
  }
  assert.equal(kinds.filter((k) => k === 'show').length >= 3, true);
});

test('commercials switched off: programmes back to back, even with lists', async () => {
  const channel = {
    id: 'ch-plain', enabled: true, settings: { includeCommercials: false }, pluginConfig: { breaksEnabled: true }, cachedVideos: shows(),
    breakPool: { commercials: [{ id: 'ad0', duration: 30 }], bumpers: [{ id: 'bump0', duration: 10 }] },
  };
  const { played } = await playOrder(channel, { stopAfter: 6 });
  assert.ok(played.every((id) => kind(id) === 'show'));
});

test('lists for every channel (COMMERCIALS_YAML) apply when commercials are switched on', async () => {
  db.data.breakPool = { commercials: [{ id: 'adg', duration: 200 }], bumpers: [] };
  try {
    const on = await playOrder({ id: 'ch-on', enabled: true, settings: { includeCommercials: true }, cachedVideos: shows() }, { stopAfter: 6 });
    assert.deepEqual(fromFirstShow(on.played).slice(0, 5), ['show', 'ad', 'show', 'ad', 'show']);
    const off = await playOrder({ id: 'ch-off2', enabled: true, settings: { includeCommercials: false }, cachedVideos: shows() }, { stopAfter: 4 });
    assert.ok(off.played.every((id) => kind(id) === 'show'));
  } finally {
    delete db.data.breakPool;
  }
});

test('a break clip that is gone is skipped, marked dead and the show goes on', async () => {
  const pool = { commercials: [{ id: 'adgone', duration: 200 }], bumpers: [{ id: 'bump0', duration: 10 }] };
  const channel = { id: 'ch-gone', enabled: true, settings: { includeCommercials: true }, cachedVideos: shows(), breakPool: pool };
  const { played } = await playOrder(channel, {
    stopAfter: 7,
    resolve: (id) => {
      if (id === 'adgone') throw Object.assign(new Error('Video unavailable'), { permanent: true });
      return { id };
    },
  });
  assert.ok(!played.includes('adgone'));
  assert.equal(pool.commercials[0].isDead, true);
  assert.ok(played.filter((id) => kind(id) === 'show').length >= 3, 'programmes kept playing');
  assert.equal(channel.cachedVideos.some((v) => v.isDead), false, 'no programme was blamed for it');
});


// --- staying on the guide ---------------------------------------------------------------

// A viewing session with the clock under the test's control: every video
// "plays" for as long as it lasts (plus `lagMs`, the seconds lost finding the
// next one), and what was sent to FFmpeg is recorded with the time and the
// position it started from.
async function session(channel, { startAt, videos, lagMs = 0, resolveMs = 0, stallMs = {} }) {
  const saved = { resolve: ytdlp.resolveYouTubeUrl, create: ffmpeg.createStream, now: Date.now };
  const clock = require('../src/channels/virtualClock');
  let now = startAt;
  Date.now = () => now;
  const aired = [];
  const res = fakeResponse();
  const byId = Object.fromEntries(channel.cachedVideos.map((v) => [v.id, v]));
  ytdlp.resolveYouTubeUrl = async (id) => {
    now += resolveMs;
    return { id };
  };
  ffmpeg.createStream = (resolved, seek, out) => {
    aired.push({ id: resolved.id, seek, at: now, guide: clock.getPlayheadForChannel(channel, now) });
    const n = aired.length;
    if (n >= videos) setImmediate(() => out.emit('close'));
    else {
      setImmediate(() => {
        now += (byId[resolved.id].duration - seek) * 1000 + lagMs + (stallMs[n] || 0);
        out.emit('videoEnd', 0, { bytes: 5e6, elapsedMs: 60000, stderrTail: '' });
      });
    }
    return { kill() {} };
  };
  db.data.channels = [channel];
  const q = quiet();
  try {
    const closed = new Promise((r) => res.once('close', r));
    await streamManager.startChannelStream(channel.id, res);
    await closed;
  } finally {
    q.restore();
    Object.assign(ytdlp, { resolveYouTubeUrl: saved.resolve });
    ffmpeg.createStream = saved.create;
    Date.now = saved.now;
  }
  return { aired, log: q.lines };
}
const lineup = (id, n = 30) => ({ id, enabled: true, name: id, channelNumber: 12, settings: {}, cachedVideos: Array.from({ length: n }, (_, i) => video(`${id}-v${i}`, 1100 + ((i * 173) % 900))) });
const evening = Date.UTC(2026, 11, 20, 22, 31, 7); // 5:31 pm in New York: a session that runs across midnight UTC

test('tuning in lands on the video the guide shows, at the second the guide shows', async () => {
  const ch = lineup('ch-tune');
  const clock = require('../src/channels/virtualClock');
  const head = clock.getPlayheadForChannel(ch, evening);
  assert.ok(head.seekSeconds > 60, 'this moment is well into a video');
  const { aired } = await session(ch, { startAt: evening, videos: 1 });
  assert.deepEqual([aired[0].id, aired[0].seek], [head.video.id, head.seekSeconds]);
  // Finding the video took four seconds: it starts four seconds further in, not behind
  const slow = await session(ch, { startAt: evening, videos: 1, resolveMs: 4000 });
  assert.deepEqual([slow.aired[0].id, slow.aired[0].seek], [head.video.id, head.seekSeconds + 4]);
});

test('a whole evening, across midnight UTC: every video starts when the guide says it does', async () => {
  const ch = lineup('ch-evening');
  const clock = require('../src/channels/virtualClock');
  const guide = clock.getSchedule(ch, evening, evening + 8 * 3600000);
  const { aired } = await session(ch, { startAt: evening, videos: 16 });
  assert.ok(aired.at(-1).at > Date.UTC(2026, 11, 21, 2), 'the session ran past midnight UTC');
  assert.deepEqual(aired.map((a) => a.id), guide.slice(0, 16).map((g) => g.video.id), 'the guide\'s programmes, in the guide\'s order');
  for (let i = 1; i < aired.length; i++) {
    assert.equal(aired[i].seek, 0);
    assert.equal(aired[i].at, guide[i].start, 'on the second');
  }
});

test('a few seconds lost between videos never clip the next one, and never add up', async () => {
  const ch = lineup('ch-lag');
  // 12 seconds lost at every change of video
  const { aired, log } = await session(ch, { startAt: evening, videos: 14, lagMs: 12000 });
  const behind = aired.map((a) => (a.guide.video.id === a.id ? a.guide.seekSeconds - a.seek : null));
  assert.ok(behind.slice(1).every((b) => b !== null), 'always on the programme the guide shows');
  assert.ok(Math.max(...behind) <= 42, `never more than the tolerance plus one change behind (${behind.join(', ')})`);
  const rejoined = aired.filter((a, i) => i > 0 && a.seek > 0);
  assert.ok(rejoined.length >= 2, 'it catches up by joining a video a little way in, every few videos');
  assert.ok(rejoined.every((a) => a.seek >= 30 && a.seek <= 45 && a.seek === a.guide.seekSeconds));
  assert.ok(log.some((l) => /behind the guide, rejoining it/.test(l)));
  assert.equal(aired.filter((a, i) => i > 0 && a.seek === 0).length >= 9, true, 'most videos still start from their beginning');
});

test('after a long stall the channel rejoins the guide where it is now', async () => {
  const ch = lineup('ch-stall');
  // The third video hangs for 50 minutes (a network drop, a paused player)
  const { aired } = await session(ch, { startAt: evening, videos: 5, stallMs: { 3: 50 * 60000 } });
  const back = aired[3];
  assert.deepEqual([back.id, back.seek], [back.guide.video.id, back.guide.seekSeconds], 'not the video that would have been next 50 minutes ago');
  assert.ok(back.seek > 0);
  assert.deepEqual([aired[4].id, aired[4].seek], [aired[4].guide.video.id, 0], 'and from there on it is on time again');
});

test('a video that will not play is skipped without leaving the guide\'s order', async () => {
  const ch = lineup('ch-skip');
  const clock = require('../src/channels/virtualClock');
  const guide = clock.getSchedule(ch, evening, evening + 4 * 3600000).map((g) => g.video.id);
  const bad = guide[2];
  const saved = ytdlp.resolveYouTubeUrl;
  const { aired } = await (async () => {
    const run = session(ch, { startAt: evening, videos: 5 });
    // session() has just put its own resolver in place: wrap it
    const inner = ytdlp.resolveYouTubeUrl;
    ytdlp.resolveYouTubeUrl = async (id) => {
      if (id === bad) throw Object.assign(new Error('Video unavailable'), { permanent: false });
      return inner(id);
    };
    return run;
  })();
  ytdlp.resolveYouTubeUrl = saved;
  assert.deepEqual(aired.map((a) => a.id), [guide[0], guide[1], guide[3], guide[4], guide[5]]);
});

// --- IPTV relay ---------------------------------------------------------------

let media;
let origin;
let relayBlocked = ''; // set when FFmpeg can't open a socket here (some sandboxes)
const hits = [];

// Relay tests need FFmpeg to reach a local HTTP server. Skip, don't fail,
// where the machine doesn't allow it.
const relayOk = (t) => {
  if (!relayBlocked) return true;
  t.skip(relayBlocked);
  return false;
};

test.before(async () => {
  if (!hasFfmpeg) return;
  media = tmpDir();
  const gen = spawnSync(
    config.ffmpegPath,
    ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440',
      '-t', '4', '-c:v', 'mpeg2video', '-g', '25', '-c:a', 'mp2', '-f', 'hls', '-hls_time', '1', '-hls_list_size', '0',
      '-hls_segment_filename', path.join(media, 'seg%d.ts'), path.join(media, 'live.m3u8')],
    { encoding: 'utf8' }
  );
  assert.equal(gen.status, 0, gen.stderr);
  // A minute long, for the stop test: it must still be playing when stopped
  const long = spawnSync(
    config.ffmpegPath,
    ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-t', '60', '-c:v', 'mpeg2video', '-q:v', '20', '-f', 'mpegts', path.join(media, 'long.ts')],
    { encoding: 'utf8' }
  );
  assert.equal(long.status, 0, long.stderr);
  fs.writeFileSync(path.join(media, 'whole.ts'), Buffer.concat(fs.readdirSync(media).filter((f) => /^seg\d+\.ts$/.test(f)).sort().map((f) => fs.readFileSync(path.join(media, f)))));
  origin = await serve((req, res) => {
    hits.push({ url: req.url, ua: req.headers['user-agent'], referer: req.headers.referer });
    const file = path.join(media, path.basename(req.url.split('?')[0]));
    if (req.url.startsWith('/dead') || !fs.existsSync(file)) {
      res.writeHead(404);
      return res.end('gone');
    }
    res.writeHead(200, { 'Content-Type': file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t' });
    fs.createReadStream(file).pipe(res);
  });
  const reach = await ffmpegReaches(config.ffmpegPath, `${origin.url}/whole.ts`);
  if (!reach.ok) relayBlocked = `ffmpeg can't open a local socket here (${reach.why})`;
});
test.after(async () => {
  if (origin) await origin.close();
});

function relay(input, mode) {
  return new Promise((resolve) => {
    const out = new PassThrough();
    const chunks = [];
    out.on('data', (c) => chunks.push(c));
    const q = quiet();
    out.once('videoEnd', (code, info) => {
      q.restore();
      resolve({ code, info, data: Buffer.concat(chunks) });
    });
    ffmpeg.createIptvStream(input, out, mode);
  });
}

const isMpegTs = (buf) => buf.length > 188 * 3 && buf[0] === 0x47 && buf[188] === 0x47 && buf[376] === 0x47;

test('IPTV: an MPEG-TS stream is relayed as it is', needsFfmpeg, async (t) => {
  if (!relayOk(t)) return;
  const { code, data } = await relay({ url: `${origin.url}/whole.ts` }, 'copy');
  assert.equal(code, 0);
  assert.ok(isMpegTs(data), 'MPEG-TS out');
});

test('IPTV: an HLS playlist is relayed, with the playlist\'s headers', needsFfmpeg, async (t) => {
  if (!relayOk(t)) return;
  hits.length = 0;
  const { code, data } = await relay({ url: `${origin.url}/live.m3u8`, headers: { 'User-Agent': 'TestTV/1.0', Referer: 'https://tv.example/' } }, 'copy');
  assert.equal(code, 0);
  assert.ok(isMpegTs(data));
  assert.ok(hits.some((h) => h.url.startsWith('/seg')), 'the segments were fetched');
  const first = hits.find((h) => h.url.startsWith('/live.m3u8'));
  assert.equal(first.ua, 'TestTV/1.0');
  assert.equal(first.referer, 'https://tv.example/');
});

test('IPTV: FFmpeg will not open a local file, whatever the playlist says', needsFfmpeg, async () => {
  for (const url of [path.join(media, 'whole.ts'), `file://${path.join(media, 'whole.ts')}`]) {
    const { code, data, info } = await relay({ url }, 'copy');
    assert.notEqual(code, 0, url);
    assert.equal(data.length, 0, url);
    assert.match(info.stderrTail, /not on whitelist|Protocol/i, 'refused by the protocol whitelist');
  }
});

test('IPTV: a dead address fails instead of hanging', needsFfmpeg, async () => {
  const { code, data } = await relay({ url: `${origin.url}/dead.ts` }, 'copy');
  assert.notEqual(code, 0);
  assert.equal(data.length, 0);
});

test('stopping a stream ends FFmpeg even when nobody is reading it', needsFfmpeg, async () => {
  // The viewer went away: nothing reads the output, FFmpeg fills the pipe
  // and blocks. A stop has to end it anyway, or it holds a tuner for good.
  const out = new PassThrough({ highWaterMark: 16 * 1024 });
  out.pause();
  const q = quiet();
  try {
    const proc = ffmpeg.createLocalStream(path.join(media, 'long.ts'), out);
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(proc.exitCode, null, 'still playing before the stop');
    const exited = new Promise((r) => proc.once('exit', () => r(true)));
    proc.kill('SIGTERM');
    const gone = await Promise.race([exited, new Promise((r) => setTimeout(() => r(false), 6000))]);
    if (!gone) spawnSync('kill', ['-9', String(proc.pid)]);
    assert.equal(gone, true, 'FFmpeg exited after the stop');
  } finally {
    q.restore();
  }
});

// Tune a channel through a real HTTP response and read the first bytes
async function tune(channel) {
  db.data.channels = [channel];
  const app = express();
  app.get('/stream/:id', (req, res) => streamManager.startChannelStream(req.params.id, res));
  const server = await new Promise((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  const q = quiet();
  try {
    return await new Promise((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${server.address().port}/stream/${channel.id}`, { agent: false }, (res) => {
        const chunks = [];
        let size = 0;
        const done = () => {
          req.destroy();
          resolve({ status: res.statusCode, type: res.headers['content-type'], data: Buffer.concat(chunks), log: q.lines });
        };
        if (res.statusCode !== 200) {
          res.on('data', (c) => chunks.push(c));
          return res.on('end', done);
        }
        res.on('data', (c) => {
          chunks.push(c);
          size += c.length;
          if (size > 188 * 20) done();
        });
        res.on('end', done);
      });
      req.on('error', reject);
    });
  } finally {
    q.restore();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
}

test('issue #14: when the first stream URL is dead the next one plays', needsFfmpeg, async (t) => {
  if (!relayOk(t)) return;
  hits.length = 0;
  const channel = {
    id: 'ch-iptv-tv-failover', isLive: true, isIptv: true, enabled: true, name: 'Failover', channelNumber: 1000, settings: {},
    streamUrls: [{ url: `${origin.url}/dead.ts` }, { url: `${origin.url}/whole.ts` }],
    cachedVideos: [{ id: 'iptv:ch-iptv-tv-failover', duration: 0 }],
  };
  const { status, type, data, log } = await tune(channel);
  assert.equal(status, 200);
  assert.equal(type, 'video/MP2T');
  assert.ok(isMpegTs(data), 'the viewer got video');
  const order = hits.map((h) => h.url);
  assert.equal(order[0], '/dead.ts', 'the first URL was tried first');
  assert.ok(order.includes('/whole.ts'));
  assert.ok(log.some((l) => l.includes('switching to 2/2')), 'and the switch is in the log');
});

test('issue #14: an IPTV channel with no usable URL is a clean 503', async () => {
  const channel = { id: 'ch-iptv-tv-bad', isLive: true, isIptv: true, enabled: true, settings: {}, streamUrls: [{ url: 'file:///etc/passwd' }], cachedVideos: [] };
  const { status, data } = await tune(channel);
  assert.equal(status, 503);
  assert.match(data.toString(), /no stream URL/);
});

test('a disabled or unknown channel does not stream', async () => {
  assert.equal((await tune({ id: 'ch-x', enabled: false, cachedVideos: [] })).status, 403);
  db.data.channels = [];
  const res = fakeResponse();
  await streamManager.startChannelStream('ch-missing', res);
  assert.equal(res.statusCode, 404);
});
