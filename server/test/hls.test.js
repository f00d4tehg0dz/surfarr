'use strict';

// The clock kept running across videos (tsTimeline.js) and a channel as HLS
// (hls.js), tried on real FFmpeg output: two runs back to back, the way a
// channel's stream is made, each starting its clock at zero.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tmpDir, serve } = require('./helpers');
const { createTimeline, applyToResponse, readTimestamp, writeTimestamp, readPcr, writePcr, PACKET } = require('../src/streaming/tsTimeline');
const hls = require('../src/streaming/hls');

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
const ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
const haveFfmpeg = spawnSync(ffmpeg, ['-version']).status === 0 && spawnSync(ffprobe, ['-version']).status === 0;
const dir = tmpDir();

// A run the way the server makes one: H.264 and AAC in MPEG-TS, clock from zero.
// A one second GOP, so there are keyframes to cut at.
function run(seconds, tone) {
  const out = path.join(dir, `run-${seconds}-${tone}.ts`);
  const r = spawnSync(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=30:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=${tone}:sample_rate=44100:duration=${seconds}`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-g', '30', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', '-ac', '2',
    '-fflags', '+genpts', '-avoid_negative_ts', 'make_zero',
    '-f', 'mpegts', '-muxdelay', '0', '-muxpreload', '0', out,
  ]);
  if (r.status !== 0) throw new Error(String(r.stderr));
  return fs.readFileSync(out);
}

// Every packet's timestamps, per stream, as ffprobe reads them
function probe(buf) {
  const file = path.join(dir, `probe-${Math.random().toString(36).slice(2)}.ts`);
  fs.writeFileSync(file, buf);
  const r = spawnSync(ffprobe, ['-v', 'error', '-show_entries', 'packet=codec_type,pts,dts,flags', '-of', 'json', file], { maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(String(r.stdout)).packets;
}

function pid(p) { return ((p[1] & 0x1f) << 8) | p[2]; }

// Bytes in pieces of uneven size, the way they come off a pipe
function chunks(buf) {
  const out = [];
  let at = 0;
  let size = 1;
  while (at < buf.length) {
    out.push(buf.subarray(at, at + size));
    at += size;
    size = (size * 7 + 13) % 9000 + 1;
  }
  return out;
}

let joined = null;
function twoRuns() {
  if (!joined) joined = Buffer.concat([run(3, 440), run(3, 880)]);
  return joined;
}

test('timestamps are read and written back exactly, up to the 33-bit wrap', () => {
  const p = Buffer.alloc(PACKET);
  for (const value of [0, 1, 90000, 2 ** 30 + 12345, 2 ** 33 - 1]) {
    p[9] = 0x21; // '0010' prefix as a PES header has it
    writeTimestamp(p, 9, value);
    assert.equal(readTimestamp(p, 9), value);
    assert.equal(p[9] >> 4, 2, 'the prefix stays');
    assert.equal(p[9] & 1, 1, 'and the marker bits are set');
    p[10] = 0x7e; // reserved bits and the extension's top bit
    writePcr(p, 6, value);
    assert.equal(readPcr(p, 6), value);
    assert.equal(p[10] & 0x7f, 0x7e, 'the bits after the PCR base stay');
  }
  writeTimestamp(p, 9, 2 ** 33 + 5);
  assert.equal(readTimestamp(p, 9), 5, 'wraps round');
});

test('two runs back to back: time goes backwards without the timeline, and never with it', { skip: !haveFfmpeg && 'no FFmpeg here' }, () => {
  const raw = twoRuns();

  const before = probe(raw).filter((p) => p.codec_type === 'video').map((p) => Number(p.dts));
  assert.ok(before.some((t, i) => i && t < before[i - 1] - 90000), 'the plain join jumps back to zero (else this test proves nothing)');

  const timeline = createTimeline();
  const fixed = Buffer.concat([...chunks(raw).map((c) => timeline.fix(c)), timeline.flush()]);
  assert.equal(fixed.length, raw.length, 'nothing lost or added');
  assert.equal(timeline.joins, 1, 'one join found');

  const packets = probe(fixed);
  for (const kind of ['video', 'audio']) {
    const times = packets.filter((p) => p.codec_type === kind).map((p) => Number(kind === 'video' ? p.dts : p.pts));
    assert.ok(times.length > 50, `${kind} is there`);
    for (let i = 1; i < times.length; i++) {
      assert.ok(times[i] > times[i - 1], `${kind} time goes forward at packet ${i}: ${times[i - 1]} then ${times[i]}`);
      assert.ok(times[i] - times[i - 1] < 90000, `${kind} has no long gap at packet ${i}`);
    }
    const span = (times[times.length - 1] - times[0]) / 90000;
    assert.ok(span > 5.5 && span < 6.5, `${kind} runs for the six seconds of the two runs (${span.toFixed(2)} s)`);
  }

  // Continuity counters run on unbroken through the join
  const counters = new Map();
  for (let at = 0; at < fixed.length; at += PACKET) {
    const p = fixed.subarray(at, at + PACKET);
    if (!((p[3] >> 4) & 1)) continue; // no payload, no count
    const id = pid(p);
    const cc = p[3] & 0x0f;
    if (counters.has(id)) assert.equal(cc, (counters.get(id) + 1) & 0x0f, `pid ${id} at byte ${at}`);
    counters.set(id, cc);
  }
});

test('one run on its own comes through untouched but for the numbers it already had', { skip: !haveFfmpeg && 'no FFmpeg here' }, () => {
  const one = run(2, 600);
  const timeline = createTimeline();
  const fixed = Buffer.concat([timeline.fix(one), timeline.flush()]);
  assert.equal(timeline.joins, 0);
  assert.ok(fixed.equals(one), 'byte for byte the same');
});

test('the stream is cut into pieces that each start with the tables and a keyframe', { skip: !haveFfmpeg && 'no FFmpeg here' }, () => {
  const timeline = createTimeline();
  const fixed = Buffer.concat([...chunks(twoRuns()).map((c) => timeline.fix(c)), timeline.flush()]);
  const pieces = [];
  const segmenter = hls.createSegmenter((piece) => pieces.push(piece), { target: 2, longest: 6 });
  // The segmenter takes whole packets, any number at a time
  for (let at = 0, n = 1; at < fixed.length; n = (n * 5 + 3) % 40 + 1) {
    segmenter.push(fixed.subarray(at, at + n * PACKET));
    at += n * PACKET;
  }
  segmenter.end();
  assert.ok(pieces.length >= 2, `cut into ${pieces.length} pieces`);
  for (const [i, piece] of pieces.entries()) {
    assert.equal(piece.data.length % PACKET, 0);
    assert.equal(pid(piece.data), 0, `piece ${i} opens with the PAT`);
    const first = probe(piece.data).find((p) => p.codec_type === 'video');
    assert.ok(first, `piece ${i} has video`);
    assert.match(first.flags, /K/, `piece ${i} starts on a keyframe`);
    if (i < pieces.length - 1) assert.ok(piece.duration >= 2 && piece.duration < 3.1, `piece ${i} is ${piece.duration} s`);
  }
});

test('pieces cut cleanly from whole packets add up to the whole stream', { skip: !haveFfmpeg && 'no FFmpeg here' }, () => {
  const timeline = createTimeline();
  const fixed = Buffer.concat([timeline.fix(twoRuns()), timeline.flush()]);
  const pieces = [];
  const segmenter = hls.createSegmenter((piece) => pieces.push(piece), { target: 2, longest: 6 });
  segmenter.push(fixed);
  segmenter.end();
  const total = pieces.reduce((sum, p) => sum + p.duration, 0);
  assert.ok(total > 5.5 && total < 6.5, `${total.toFixed(2)} s in all`);
});

test('a playlist lists the pieces in order, and says when the stream has ended', () => {
  const pieces = [{ n: 7, duration: 4.004 }, { n: 8, duration: 3.5 }];
  const live = hls.playlist(pieces, 7, false);
  assert.equal(live, '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:5\n#EXT-X-MEDIA-SEQUENCE:7\n#EXTINF:4.004,\n7.ts\n#EXTINF:3.500,\n8.ts\n');
  assert.match(hls.playlist(pieces, 7, true), /#EXT-X-ENDLIST\n$/);
});

test('a viewing collects pieces as the stream comes in, and ends with it', { skip: !haveFfmpeg && 'no FFmpeg here' }, async () => {
  const data = twoRuns();
  const session = hls.createSession('test-channel', async (sink) => {
    sink.setHeader('Content-Type', 'video/MP2T');
    sink.flushHeaders();
    for (const c of chunks(data)) sink.write(c);
    sink.end();
  });
  await hls.firstPiece(session, 5000);
  assert.ok(session.pieces.length >= 1, 'a piece is there to start on');
  if (!session.ended) await new Promise((resolve) => session.sink.on('finish', resolve));
  assert.ok(session.ended);
  assert.ok(session.pieces.length >= 1);
  assert.equal(session.failure, null);
  assert.ok(hls.sessions.has(session.id));
  clearInterval(session.watch);
});

test('a channel that refuses ends the viewing with its reason', async () => {
  const session = hls.createSession('missing', async (sink) => sink.status(404).json({ error: 'Channel not found' }));
  await hls.firstPiece(session, 2000);
  assert.ok(session.ended);
  assert.equal(session.pieces.length, 0);
  assert.equal(session.failure, 'Channel not found');
});

test('a channel that throws ends the viewing too', async () => {
  const session = hls.createSession('broken', async () => { throw new Error('no ffmpeg'); });
  await hls.firstPiece(session, 2000);
  assert.ok(session.ended);
  assert.equal(session.failure, 'no ffmpeg');
});

test('/stream?timeline=continuous: a response sends the stream rewritten, and errors as they were', { skip: !haveFfmpeg && 'no FFmpeg here' }, async () => {
  const raw = twoRuns();
  const server = await serve((req, res) => {
    applyToResponse(res);
    if (req.url === '/error') {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ error: 'All tuners are in use' }));
    }
    res.setHeader('Content-Type', 'video/MP2T');
    for (const c of chunks(raw)) res.write(c);
    res.end();
  });
  try {
    const got = Buffer.from(await (await fetch(`${server.url}/stream`)).arrayBuffer());
    const timeline = createTimeline();
    const want = Buffer.concat([timeline.fix(raw), timeline.flush()]);
    assert.ok(got.equals(want), 'the same bytes as the timeline makes');
    assert.ok(!got.equals(raw), 'and not the raw join');
    const error = await fetch(`${server.url}/error`);
    assert.equal(error.status, 503);
    assert.deepEqual(await error.json(), { error: 'All tuners are in use' });
  } finally {
    await server.close();
  }
});

test.after(() => {
  hls.stopAll();
  fs.rmSync(dir, { recursive: true, force: true });
});
