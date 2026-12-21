'use strict';

// A stand-in SurfArr for trying the app on an emulator in CI: discover.json,
// a one-channel lineup, an empty guide, and a channel that is two FFmpeg runs
// joined over and over, each starting its clock at zero the way a real
// channel's videos do. Sent at the pace it plays, through the server's own
// continuous timeline when the app asks for it.
//
//   node ci/standin.js <port>     (FFmpeg on the PATH)

const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');
const { createTimeline } = require(path.join(__dirname, '../../server/src/streaming/tsTimeline'));

const port = Number(process.argv[2] || 8888);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'standin-'));
const SECONDS = 6;

function run(tone) {
  const out = path.join(dir, `run-${tone}.ts`);
  const r = spawnSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=30:duration=${SECONDS}`,
    '-f', 'lavfi', '-i', `sine=frequency=${tone}:sample_rate=48000:duration=${SECONDS}`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'main', '-g', '30', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '96k', '-ac', '2',
    '-fflags', '+genpts', '-avoid_negative_ts', 'make_zero', '-f', 'mpegts', '-muxdelay', '0', '-muxpreload', '0', out,
  ]);
  if (r.status !== 0) throw new Error(String(r.stderr));
  return fs.readFileSync(out);
}

const runs = [run(440), run(880)];
const bytesPerSecond = (runs[0].length + runs[1].length) / (2 * SECONDS);
let streams = 0;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const base = `http://${req.headers.host}`;
  console.log(new Date().toISOString(), req.method, req.url);
  if (url.pathname === '/discover.json') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ FriendlyName: 'CI stand-in', Manufacturer: 'Silicondust', DeviceID: '1234ABCD', TunerCount: 2, BaseURL: base, LineupURL: `${base}/lineup.json` }));
  }
  if (url.pathname === '/lineup.json') {
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify([{ GuideNumber: '12', GuideName: 'Test Pattern', URL: `${base}/stream/ch-test` }]));
  }
  if (url.pathname === '/epg.xml') {
    res.setHeader('Content-Type', 'application/xml');
    return res.end('<?xml version="1.0" encoding="UTF-8"?><tv></tv>');
  }
  if (url.pathname === '/stream/ch-test') {
    streams++;
    res.setHeader('Content-Type', 'video/MP2T');
    const timeline = url.searchParams.get('timeline') === 'continuous' ? createTimeline() : null;
    let n = 0;
    let at = 0;
    const started = Date.now();
    let sent = 0;
    const tick = setInterval(() => {
      // Keep about two seconds ahead of the clock, like a real stream with -re
      const due = ((Date.now() - started) / 1000 + 2) * bytesPerSecond;
      while (sent < due) {
        const runBuf = runs[n % 2];
        const piece = runBuf.subarray(at, at + 18800);
        at += piece.length;
        if (at >= runBuf.length) { n++; at = 0; }
        res.write(timeline ? timeline.fix(piece) : piece);
        sent += piece.length;
      }
    }, 100);
    req.on('close', () => clearInterval(tick));
    return;
  }
  res.statusCode = 404;
  res.end('{"error":"Not found"}');
});

server.listen(port, '0.0.0.0', () => console.log(`stand-in on ${port}, ${Math.round(bytesPerSecond / 1024)} KB/s`));
process.on('SIGTERM', () => { console.log(`streams asked for: ${streams}`); process.exit(0); });
