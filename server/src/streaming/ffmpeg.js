'use strict';

// FFmpeg pipeline: transcodes a YouTube CDN stream → MPEG-TS for HDHomeRun.
//
// Key design decisions:
//   - -ss BEFORE -i: fast keyframe-based seek (±10s accuracy acceptable for live TV)
//   - -reconnect flags: auto-reconnect if YouTube CDN drops the connection
//   - Per-input -user_agent / -headers: the exact headers yt-dlp negotiated.
//     Google CDN 403s requests whose UA doesn't match the client that
//     obtained the URL — this is the #1 cause of "yt-dlp works, ffmpeg dies".
//   - MPEG-TS output: required for HDHomeRun compatibility with Plex/Jellyfin
//   - DASH handling: 2 inputs (video + audio) mapped explicitly

const { spawn } = require('child_process');
const config = require('../config');
const { extraProtocols } = require('../iptv/m3u');

const SCALE_MAP = {
  '360p': '640:360',
  '480p': '854:480',
  '720p': '1280:720',
  '1080p': '1920:1080',
};

function isHttp(url) {
  return /^https?:\/\//i.test(url);
}

// Build the per-input option block for one FFmpeg input.
function inputArgs(input, seekSeconds) {
  const args = [];
  if (seekSeconds > 0) args.push('-ss', String(seekSeconds));

  if (isHttp(input.url)) {
    args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
    const headers = input.headers || {};
    const ua = headers['User-Agent'] || headers['user-agent'];
    if (ua) args.push('-user_agent', ua);
    const headerLines = Object.entries(headers)
      .filter(([k]) => !/^user-agent$/i.test(k))
      .map(([k, v]) => `${k}: ${v}`);
    if (headerLines.length) args.push('-headers', headerLines.join('\r\n') + '\r\n');
  }

  args.push('-i', input.url);
  return args;
}

// Accept both the new descriptor ({inputs:[{url,headers}]}) and the legacy
// string[] of URLs so nothing else has to change at once.
function normalizeInputs(source) {
  if (Array.isArray(source)) return source.map((url) => ({ url, headers: {} }));
  if (source && Array.isArray(source.inputs)) return source.inputs;
  if (typeof source === 'string') return [{ url: source, headers: {} }];
  throw new Error('createStream: no inputs');
}

/**
 * Spawns FFmpeg to transcode a stream to MPEG-TS, piping output to a writable.
 *
 * Emits on outputStream:
 *   'videoEnd'    (code, { bytes, elapsedMs, stderrTail })
 *   'ffmpegError' (err)
 *
 * @param {object|string[]} source — resolver result or legacy URL list
 * @param {number} seekSeconds — start position in seconds (0 = from beginning)
 * @param {import('stream').Writable} outputStream — HTTP response or passthrough
 * @returns {import('child_process').ChildProcess}
 */
function createStream(source, seekSeconds, outputStream) {
  const inputs = normalizeInputs(source);
  const scale = SCALE_MAP[config.streamQuality] || SCALE_MAP['720p'];
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error'];

  // -ss BEFORE each -i applies the seek independently to each input. For DASH
  // (separate video + audio URLs), failing to seek the audio input causes
  // audio from t=0 under video from seekSeconds.
  for (const input of inputs) args.push(...inputArgs(input, seekSeconds));

  if (inputs.length >= 2) {
    args.push('-map', '0:v:0', '-map', '1:a:0');
  } else {
    args.push('-map', '0:v:0?', '-map', '0:a:0?');
  }

  args.push(
    '-sn', '-dn',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-tune', 'zerolatency',
    '-vf', `scale=${scale}:force_original_aspect_ratio=decrease,pad=${scale}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
    '-c:a', 'aac',
    '-b:a', '128k',
    '-ar', '44100',
    '-ac', '2',
    // Regenerate PTS/DTS from scratch. YouTube DASH streams often have very large
    // PCR values (not starting near 0). Without this flag MSE/Plex sees a
    // discontinuity at every segment boundary, causing A/V desync and jumping.
    '-fflags', '+genpts',
    // Push any negative timestamps up so the stream starts at t=0. Required when
    // -ss (seek) produces audio frames with negative DTS values.
    '-avoid_negative_ts', 'make_zero',
    '-max_muxing_queue_size', '1024',
    '-f', 'mpegts',
    '-muxdelay', '0',
    '-muxpreload', '0',
    'pipe:1'
  );

  return spawnFfmpeg(args, outputStream);
}

/**
 * Relay a LIVE stream (YouTube HLS) to MPEG-TS.
 *
 * mode 'copy'      — no re-encode: near-zero CPU, exactly what YouTube sends
 *                    (h264/aac in TS segments, which is HDHomeRun-compatible)
 * mode 'transcode' — same libx264 pipeline as VOD, for players that choke on
 *                    the copied stream or when the source isn't h264/aac
 *
 * The stream manager tries copy first and falls back to transcode if copy
 * dies within a few seconds.
 */
function createLiveStream(source, outputStream, mode) {
  const inputs = normalizeInputs(source);
  const scale = SCALE_MAP[config.streamQuality] || SCALE_MAP['720p'];
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error'];

  for (const input of inputs) {
    if (isHttp(input.url)) {
      const headers = input.headers || {};
      const ua = headers['User-Agent'] || headers['user-agent'];
      if (ua) args.push('-user_agent', ua);
      const headerLines = Object.entries(headers)
        .filter(([k]) => !/^user-agent$/i.test(k))
        .map(([k, v]) => `${k}: ${v}`);
      if (headerLines.length) args.push('-headers', headerLines.join('\r\n') + '\r\n');
      // Live HLS: start near the live edge, keep re-reading the playlist
      args.push('-live_start_index', '-3', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
    }
    args.push('-i', input.url);
  }

  if (inputs.length >= 2) args.push('-map', '0:v:0', '-map', '1:a:0');
  else args.push('-map', '0:v:0?', '-map', '0:a:0?');
  args.push('-sn', '-dn');

  if (mode === 'transcode') {
    args.push(
      '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency',
      '-vf', `scale=${scale}:force_original_aspect_ratio=decrease,pad=${scale}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
      '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2'
    );
  } else {
    args.push('-c:v', 'copy', '-c:a', 'copy');
  }

  args.push(
    '-fflags', '+genpts',
    '-avoid_negative_ts', 'make_zero',
    '-max_muxing_queue_size', '1024',
    '-f', 'mpegts',
    '-muxdelay', '0',
    '-muxpreload', '0',
    'pipe:1'
  );

  return spawnFfmpeg(args, outputStream);
}

/**
 * Relay a direct IPTV stream (HLS, MPEG-TS or DASH over http/https).
 * Copy mode passes the stream through untouched; transcode is the fallback
 * for streams a player can't take as they are.
 *
 * @param {{url: string, headers?: object}} input
 * @param {{container?: 'mp4', plan?: {video: string, audio: string}}} [opts] — for the browser player
 */
// Everything FFmpeg (or ffprobe) needs before "-i" to open an IPTV address
function iptvInputArgs(input) {
  const headers = input.headers || {};
  const args = [];
  // The playlist came from the network: never let it reach local files.
  // http(s) plus whatever IPTV_ALLOW_PROTOCOLS adds ("file" can't be added).
  args.push('-protocol_whitelist', ['http', 'https', 'tcp', 'tls', 'crypto', ...extraProtocols()].join(','));
  const isHttp = /^https?:\/\//i.test(input.url);
  const ua = headers['User-Agent'] || headers['user-agent'];
  if (isHttp && ua) args.push('-user_agent', ua);
  const headerLines = Object.entries(headers)
    .filter(([k]) => !/^user-agent$/i.test(k))
    .map(([k, v]) => `${k}: ${String(v).replace(/[\r\n]/g, ' ')}`);
  // These are options of the http protocol; FFmpeg refuses them on anything else
  if (isHttp) {
    if (headerLines.length) args.push('-headers', headerLines.join('\r\n') + '\r\n');
    args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
    args.push('-rw_timeout', '15000000');
  }
  // -live_start_index belongs to the HLS demuxer only
  if (/\.m3u8(\?|#|$)/i.test(input.url)) args.push('-live_start_index', '-3');
  return args;
}

// The dashboard's player is a <video> tag, and a browser only plays H.264
// (8-bit 4:2:0) with AAC. Whatever a channel sends that already is that gets
// passed through; the rest is converted. With no answer from the probe both
// are converted, which always plays.
function browserPlan(streams) {
  if (!Array.isArray(streams) || !streams.length) return { video: 'transcode', audio: 'transcode' };
  const video = streams.find((s) => s && s.codec_type === 'video');
  const audio = streams.find((s) => s && s.codec_type === 'audio');
  return {
    video: !video ? 'none' : video.codec_name === 'h264' && (!video.pix_fmt || /^yuvj?420p$/.test(video.pix_fmt)) ? 'copy' : 'transcode',
    audio: !audio ? 'none' : audio.codec_name === 'aac' ? 'copy' : 'transcode',
  };
}

// Output side of an IPTV relay: MPEG-TS for tuners and IPTV apps, or
// (opts.container 'mp4') fragmented MP4 a browser can play as it arrives.
function iptvOutputArgs(mode, opts = {}) {
  const scale = SCALE_MAP[config.streamQuality] || SCALE_MAP['720p'];
  const x264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency',
    '-vf', `scale=${scale}:force_original_aspect_ratio=decrease,pad=${scale}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`];
  const args = [];

  if (opts.container === 'mp4') {
    const plan = mode === 'transcode' ? { video: 'transcode', audio: 'transcode', ...(opts.plan && opts.plan.video === 'none' ? { video: 'none' } : {}), ...(opts.plan && opts.plan.audio === 'none' ? { audio: 'none' } : {}) }
      : opts.plan || { video: 'transcode', audio: 'transcode' };
    if (plan.video === 'none') args.push('-vn');
    else if (plan.video === 'copy') args.push('-c:v', 'copy');
    // A keyframe every 2 seconds, so the picture starts quickly
    else args.push(...x264, '-force_key_frames', 'expr:gte(t,n_forced*2)');
    if (plan.audio === 'none') args.push('-an');
    // MPEG-TS carries AAC with ADTS headers; MP4 wants them stripped
    else if (plan.audio === 'copy') args.push('-c:a', 'copy', '-bsf:a', 'aac_adtstoasc');
    else args.push('-c:a', 'aac', '-b:a', '128k', '-ac', '2');
    args.push('-fflags', '+genpts', '-avoid_negative_ts', 'make_zero', '-max_muxing_queue_size', '1024');
    // moov first and then one fragment per keyframe: playable while it downloads
    args.push('-movflags', '+frag_keyframe+empty_moov+default_base_moof');
    if (plan.video === 'none') args.push('-frag_duration', '2000000');
    args.push('-f', 'mp4', 'pipe:1');
    return args;
  }

  if (mode === 'transcode') args.push(...x264, '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2');
  else args.push('-c:v', 'copy', '-c:a', 'copy');
  args.push('-fflags', '+genpts', '-avoid_negative_ts', 'make_zero', '-max_muxing_queue_size', '1024', '-f', 'mpegts', '-muxdelay', '0', '-muxpreload', '0', 'pipe:1');
  return args;
}

function iptvArgs(input, mode, opts = {}) {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', ...iptvInputArgs(input), '-i', input.url, '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn', ...iptvOutputArgs(mode, opts)];
}

function createIptvStream(input, outputStream, mode, opts = {}) {
  return spawnFfmpeg(iptvArgs(input, mode, opts), outputStream);
}

// What codecs a channel sends, asked once and remembered for a few hours.
// Resolves to ffprobe's stream list, or null when it can't be found out.
const probeCache = new Map(); // url → { at, streams }
const PROBE_TTL_MS = 6 * 3600 * 1000;

function probeIptv(input) {
  const hit = probeCache.get(input.url);
  if (hit && Date.now() - hit.at < PROBE_TTL_MS) return Promise.resolve(hit.streams);
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    let timer = null;
    const finish = (streams) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (streams) {
        if (probeCache.size > 2000) probeCache.clear();
        probeCache.set(input.url, { at: Date.now(), streams });
      }
      resolve(streams);
    };
    let proc;
    try {
      proc = spawn(
        config.ffprobePath,
        ['-v', 'error', ...iptvInputArgs(input), '-analyzeduration', '4000000', '-probesize', '4000000',
          '-show_entries', 'stream=codec_type,codec_name,pix_fmt', '-of', 'json', '-i', input.url],
        { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
      );
    } catch {
      finish(null);
      return;
    }
    timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch {}
      finish(null);
    }, 15000);
    proc.stdout.on('data', (d) => { out += d; });
    proc.on('error', () => finish(null));
    proc.on('close', () => {
      try {
        const streams = JSON.parse(out).streams;
        finish(Array.isArray(streams) && streams.length ? streams : null);
      } catch {
        finish(null);
      }
    });
  });
}

/**
 * Transcode a local video file (e.g. a commercial) to MPEG-TS.
 */
function createLocalStream(filePath, outputStream) {
  const scale = SCALE_MAP[config.streamQuality] || SCALE_MAP['720p'];
  const args = [
    '-hide_banner', '-nostdin', '-loglevel', 'error',
    '-re',
    '-i', filePath,
    '-map', '0:v:0?', '-map', '0:a:0?',
    '-sn', '-dn',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-tune', 'zerolatency',
    '-vf', `scale=${scale}:force_original_aspect_ratio=decrease,pad=${scale}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
    '-c:a', 'aac',
    '-b:a', '128k',
    '-ar', '44100',
    '-ac', '2',
    '-fflags', '+genpts',
    '-avoid_negative_ts', 'make_zero',
    '-f', 'mpegts',
    '-muxdelay', '0',
    '-muxpreload', '0',
    'pipe:1',
  ];
  return spawnFfmpeg(args, outputStream);
}

function spawnFfmpeg(args, outputStream) {
  const startedAt = Date.now();
  let bytes = 0;
  let stderrTail = '';

  const proc = spawn(config.ffmpegPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  proc.stdout.on('data', (chunk) => {
    bytes += chunk.length;
  });
  proc.stdout.pipe(outputStream, { end: false });

  proc.stderr.on('data', (d) => {
    const line = d.toString();
    stderrTail = (stderrTail + line).slice(-2000);
    console.error('[FFmpeg]', line.trim());
  });

  let ended = false;
  const end = (code, tail) => {
    if (ended) return;
    ended = true;
    outputStream.emit('videoEnd', code, { bytes, elapsedMs: Date.now() - startedAt, stderrTail: tail });
  };

  proc.on('error', (err) => {
    console.error('[FFmpeg] Process error:', err.message);
    outputStream.emit('ffmpegError', err);
    // Depending on the Node version 'close' may or may not follow a spawn
    // failure — surface exactly one videoEnd either way.
    setImmediate(() => end(-1, err.message));
  });

  proc.on('close', (code) => end(code, stderrTail));

  // Stopping a stream (viewer changed channel, closed the player): SIGTERM
  // alone is not enough. Once the viewer is gone our side of the pipe stops
  // reading, FFmpeg blocks writing to it and never gets round to exiting,
  // and the process sits there holding a tuner. Drop our end of the pipe so
  // its write fails, and SIGKILL it if it still hasn't gone.
  const kill = proc.kill.bind(proc);
  proc.kill = (signal = 'SIGTERM') => {
    try { proc.stdout.unpipe(outputStream); } catch {}
    try { proc.stdout.destroy(); } catch {}
    const sent = kill(signal);
    if (proc.exitCode === null && proc.signalCode === null) {
      const force = setTimeout(() => {
        if (proc.exitCode === null && proc.signalCode === null) kill('SIGKILL');
      }, 3000);
      force.unref();
      proc.once('exit', () => clearTimeout(force));
    }
    return sent;
  };

  return proc;
}

module.exports = { createStream, createLiveStream, createLocalStream, createIptvStream, probeIptv, browserPlan, iptvArgs, iptvOutputArgs };
