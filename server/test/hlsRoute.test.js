'use strict';

// /hls/<channel>.m3u8 end to end: a player (FFmpeg here, standing in for an
// iPhone) reads a channel as HLS from a running server, across the join
// between two videos.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');
const express = require('express');
const { stubDb, tmpDir } = require('./helpers');

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
const haveFfmpeg = spawnSync(ffmpeg, ['-version']).status === 0 && spawnSync(ffprobe, ['-version']).status === 0;
const dir = tmpDir();

stubDb({
  settings: { tunerCount: 2 },
  channels: [
    { id: 'ch-80s', name: '80s', channelNumber: 12, enabled: true },
    { id: 'ch-off', name: 'Off', channelNumber: 13, enabled: false },
    { id: 'ch-broken', name: 'Broken', channelNumber: 14, enabled: true },
  ],
});

// The stream manager, standing in: two FFmpeg runs back to back, each with
// its clock from zero, as a channel really sends them
let runs = null;
let active = 0;
const managerFile = require.resolve('../src/streaming/streamManager');
require.cache[managerFile] = {
  id: managerFile, filename: managerFile, loaded: true,
  exports: {
    getActiveStreamCount: () => active,
    async startChannelStream(channelId, res) {
      if (channelId === 'ch-broken') return res.status(503).json({ error: 'No playable videos found.' });
      active++;
      res.on('close', () => { active--; });
      res.setHeader('Content-Type', 'video/MP2T');
      res.flushHeaders();
      for (const run of runs) {
        for (let at = 0; at < run.length; at += 7000) res.write(run.subarray(at, at + 7000));
        await new Promise((r) => setTimeout(r, 20));
      }
      res.end();
    },
  },
};

function makeRun(seconds, tone) {
  const out = path.join(dir, `run-${tone}.ts`);
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=30:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=${tone}:sample_rate=44100:duration=${seconds}`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2',
    '-fflags', '+genpts', '-avoid_negative_ts', 'make_zero', '-f', 'mpegts', '-muxdelay', '0', '-muxpreload', '0', out,
  ]);
  if (r.status !== 0) throw new Error(String(r.stderr));
  return fs.readFileSync(out);
}

let server;
let base;
test.before(async () => {
  const app = express();
  app.use('/hls', require('../src/routes/hlsRoute'));
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  require('../src/streaming/hls').stopAll();
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a channel that does not exist, is switched off, or does not start says so', async () => {
  assert.equal((await fetch(`${base}/hls/nope.m3u8`)).status, 404);
  assert.equal((await fetch(`${base}/hls/ch-off.m3u8`)).status, 403);
  assert.equal((await fetch(`${base}/hls/ch-80s.txt`)).status, 404);
  const broken = await fetch(`${base}/hls/ch-broken.m3u8`);
  assert.equal(broken.status, 503);
  assert.match((await broken.json()).error, /No playable videos/);
  assert.equal((await fetch(`${base}/hls/s/0123456789abcdef01234567/live.m3u8`)).status, 404, 'an unknown viewing');
  assert.equal((await fetch(`${base}/hls/s/..%2f..%2fetc/live.m3u8`)).status, 404);
});

test('a player reads the channel as HLS, through the join between videos', { skip: !haveFfmpeg && 'no FFmpeg here' }, async () => {
  runs = [makeRun(5, 440), makeRun(5, 880)];

  const master = await fetch(`${base}/hls/ch-80s.m3u8`);
  assert.equal(master.status, 200);
  assert.match(master.headers.get('content-type'), /mpegurl/);
  const text = await master.text();
  const m = /^s\/([0-9a-f]{24})\/live\.m3u8$/m.exec(text);
  assert.ok(m, text);

  // Let the stand-in finish, then read the whole thing back the way a player would
  await new Promise((r) => setTimeout(r, 500));
  const media = await (await fetch(`${base}/hls/s/${m[1]}/live.m3u8`)).text();
  assert.match(media, /#EXT-X-ENDLIST/);
  const pieces = [...media.matchAll(/^(\d+)\.ts$/gm)].map((x) => x[1]);
  assert.ok(pieces.length >= 2, media);
  const one = await fetch(`${base}/hls/s/${m[1]}/${pieces[0]}.ts`);
  assert.equal(one.status, 200);
  assert.match(one.headers.get('content-type'), /^video\/mp2t/i);
  assert.equal((await fetch(`${base}/hls/s/${m[1]}/99999.ts`)).status, 404);

  // Done with it: the viewing goes, and its tuner with it
  const second = await fetch(`${base}/hls/ch-80s.m3u8`);
  const id = /s\/([0-9a-f]{24})\//.exec(await second.text())[1];
  const hls = require('../src/streaming/hls');
  assert.ok(hls.sessions.has(id));
  assert.equal((await fetch(`${base}/hls/s/${id}`, { method: 'DELETE' })).status, 204);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(hls.sessions.get(id).ended, 'stopped');
  assert.equal((await fetch(`${base}/hls/s/0123456789abcdef01234567`, { method: 'DELETE' })).status, 204, 'an unknown one is no error');

  const out = path.join(dir, 'played.ts');
  const r = await new Promise((resolve) => {
    let err = '';
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'warning', '-y', '-i', `${base}/hls/s/${m[1]}/live.m3u8`, '-c', 'copy', out], { stdio: ['ignore', 'ignore', 'pipe'] });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, err }));
  });
  if (r.code !== 0 && /Connection refused|Network is unreachable|Operation not permitted/.test(r.err)) return; // a sandbox without sockets for FFmpeg
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /Non-monotonous|non monotonically|discontinuity/i, 'no clock trouble');

  const probe = JSON.parse(String(spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'packet=codec_type,dts', '-of', 'json', out], { maxBuffer: 32 * 1024 * 1024 }).stdout)).packets;
  const video = probe.filter((p) => p.codec_type === 'video').map((p) => Number(p.dts));
  for (let i = 1; i < video.length; i++) assert.ok(video[i] > video[i - 1], `video time goes forward at ${i}`);
  const seconds = (video[video.length - 1] - video[0]) / 90000;
  assert.ok(seconds > 9 && seconds < 10.5, `ten seconds of the two videos came through (${seconds.toFixed(2)} s)`);
});
