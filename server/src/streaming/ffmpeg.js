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
// How long the dashboard's quick look at a stream lasts (microseconds)
const PROBE_WINDOW_US = 2500000;

// The request headers for a channel: what its playlist asks for, with the
// stream profile's on top.
function iptvHeaders(input, profile) {
  const headers = {};
  const set = (k, v) => {
    if (v === undefined || v === null || v === '') return;
    for (const have of Object.keys(headers)) if (have.toLowerCase() === k.toLowerCase()) delete headers[have];
    headers[k] = String(v).replace(/[\r\n]/g, ' ');
  };
  for (const [k, v] of Object.entries(input.headers || {})) set(k, v);
  if (profile) {
    for (const [k, v] of Object.entries(profile.headers || {})) set(k, v);
    set('User-Agent', profile.userAgent);
    set('Referer', profile.referer);
  }
  return headers;
}

// Everything FFmpeg (or ffprobe) needs before "-i" to open an IPTV address
function iptvInputArgs(input, profile, quickStart) {
  const headers = iptvHeaders(input, profile);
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
    if (!profile || profile.reconnect !== false) args.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5');
    args.push('-rw_timeout', String(((profile && profile.timeoutSeconds) || 15) * 1000000));
  }
  // How long FFmpeg looks at a stream before it starts: less for a quick
  // start, more for streams whose sound or picture turns up late
  if (profile && profile.analyze === 'fast') args.push('-analyzeduration', '1000000', '-probesize', '1000000');
  else if (profile && profile.analyze === 'long') args.push('-analyzeduration', '10000000', '-probesize', '20000000');
  // The dashboard player has just looked at this stream (probeIptv) and saw
  // both picture and sound in this long, so FFmpeg needn't take its usual 5
  // seconds over it again. That is half the wait for the picture.
  else if (quickStart) args.push('-analyzeduration', String(PROBE_WINDOW_US));
  // -live_start_index belongs to the HLS demuxer only
  if (/\.m3u8(\?|#|$)/i.test(input.url)) args.push('-live_start_index', '-3');
  return args;
}

// The dashboard's player is a <video> tag, and a browser only plays H.264
// (8-bit 4:2:0) with AAC. Whatever a channel sends that already is that gets
// passed through; the rest is converted. With no answer from the probe both
// are converted, which always plays.
//
// "none" means the quick look at the stream did not see one. It may still be
// there (sound often starts a moment after the picture), so it is never
// switched off on that word alone: it is converted if it turns up.
function browserPlan(streams) {
  if (!Array.isArray(streams) || !streams.length) return { video: 'transcode', audio: 'transcode' };
  const video = streams.find((s) => s && s.codec_type === 'video');
  const audio = streams.find((s) => s && s.codec_type === 'audio');
  return {
    // A picture whose details were not seen (no pix_fmt) was joined between
    // keyframes: it can't be passed through, because the MP4 can't be started
    // without them. Converting it waits for the keyframe, however long.
    video: !video ? 'none' : video.codec_name === 'h264' && /^yuvj?420p$/.test(video.pix_fmt || '') ? 'copy' : 'transcode',
    audio: !audio ? 'none' : audio.codec_name === 'aac' ? 'copy' : 'transcode',
  };
}

// Did the quick look get as far as the picture's details? A provider hands
// the stream over from wherever it is, and the details (H.264's SPS and PPS)
// only come with a keyframe. On channels that send one every 10 seconds or
// more, the look ends before it has seen one.
function sawPicture(streams) {
  if (!Array.isArray(streams) || !streams.length) return false;
  const video = streams.find((s) => s && s.codec_type === 'video');
  return !video || !!video.pix_fmt;
}

// What a decoder says, frame after frame, while it waits for that keyframe.
// Not a fault: one line in the log says so, and the rest is dropped.
const KEYFRAME_WAIT_RE = /non-existing [SP]PS \d+ referenced|no frame!|decode_slice_header error|Last message repeated \d+ times|Missing reference picture|reference picture missing|mmco: unref short failure|co located POCs unavailable|error while decoding MB|concealing \d+ (DC|AC|MV)|Could not find ref with POC|Invalid NAL unit size|missing picture in access unit/i;

// The video side of a conversion, shaped by the stream profile
function x264Args(profile) {
  const p = profile || {};
  const filters = [];
  // Broadcast TV (antenna tuners, some satellite feeds) is interlaced
  if (p.deinterlace) filters.push('yadif=0:-1:0');
  if (p.resolution !== 'source') {
    const scale = SCALE_MAP[p.resolution] || SCALE_MAP[config.streamQuality] || SCALE_MAP['720p'];
    filters.push(`scale=${scale}:force_original_aspect_ratio=decrease`, `pad=${scale}:(ow-iw)/2:(oh-ih)/2`);
  } else {
    filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2'); // x264 wants even sizes
  }
  filters.push('format=yuv420p');
  const args = ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-vf', filters.join(',')];
  if (p.videoBitrate) args.push('-b:v', `${p.videoBitrate}k`, '-maxrate', `${p.videoBitrate}k`, '-bufsize', `${p.videoBitrate * 2}k`);
  return args;
}

// Output side of an IPTV relay: MPEG-TS for tuners and IPTV apps, or
// (opts.container 'mp4') fragmented MP4 a browser can play as it arrives.
function iptvOutputArgs(mode, opts = {}) {
  const x264 = x264Args(opts.profile);
  const audioRate = `${(opts.profile && opts.profile.audioBitrate) || 128}k`;
  const args = [];

  if (opts.container === 'mp4') {
    const plan = mode === 'transcode' ? { video: 'transcode', audio: 'transcode', ...(opts.plan && opts.plan.video === 'none' ? { video: 'none' } : {}), ...(opts.plan && opts.plan.audio === 'none' ? { audio: 'none' } : {}) }
      : opts.plan || { video: 'transcode', audio: 'transcode' };
    if (plan.video === 'copy') args.push('-c:v', 'copy');
    // A keyframe every 2 seconds, so the picture starts quickly
    else args.push(...x264, '-force_key_frames', 'expr:gte(t,n_forced*2)');
    // MPEG-TS carries AAC with ADTS headers; MP4 wants them stripped
    if (plan.audio === 'copy') args.push('-c:a', 'copy', '-bsf:a', 'aac_adtstoasc');
    else args.push('-c:a', 'aac', '-b:a', audioRate, '-ac', '2');
    args.push('-fflags', '+genpts', '-avoid_negative_ts', 'make_zero', '-max_muxing_queue_size', '1024');
    // One fragment per keyframe: playable while it downloads.
    // delay_moov matters: the file's header is only written once the first
    // packets are in hand. AAC passed through from MPEG-TS has no decoder
    // settings until then, and a header written before them leaves the
    // browser with a sound track it can't decode (picture, but silence).
    args.push('-movflags', '+frag_keyframe+empty_moov+delay_moov+default_base_moof');
    // No picture seen (radio): there are no keyframes to cut on, so cut by time
    if (plan.video === 'none') args.push('-frag_duration', '2000000');
    args.push('-f', 'mp4', 'pipe:1');
    return args;
  }

  if (mode === 'transcode') args.push(...x264, '-c:a', 'aac', '-b:a', audioRate, '-ar', '44100', '-ac', '2');
  else args.push('-c:v', 'copy', '-c:a', 'copy');
  args.push('-fflags', '+genpts', '-avoid_negative_ts', 'make_zero', '-max_muxing_queue_size', '1024', '-f', 'mpegts', '-muxdelay', '0', '-muxpreload', '0', 'pipe:1');
  return args;
}

function iptvArgs(input, mode, opts = {}) {
  // Only when that look found a picture and sound: something it missed gets the full time to turn up
  const quick = opts.container === 'mp4' && !!opts.plan && opts.plan.video !== 'none' && opts.plan.audio !== 'none' && opts.probed === true;
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', ...iptvInputArgs(input, opts.profile, quick), '-i', input.url, '-map', '0:v:0?', '-map', '0:a:0?', '-sn', '-dn', ...iptvOutputArgs(mode, opts)];
}

function createIptvStream(input, outputStream, mode, opts = {}) {
  return spawnFfmpeg(iptvArgs(input, mode, opts), outputStream);
}

// Is this the start of an MPEG-TS stream? (A sync byte every 188 bytes.)
function looksLikeTs(buf) {
  if (buf.length < 188 * 3) return false;
  for (let o = 0; o < 188 && o + 376 < buf.length; o++) {
    if (buf[o] === 0x47 && buf[o + 188] === 0x47 && buf[o + 376] === 0x47) return true;
  }
  return false;
}

/**
 * The "proxy" profile: hand the provider's MPEG-TS on as it comes, with no
 * FFmpeg in between. Ends the same way an FFmpeg relay does (a 'videoEnd'
 * event on the output), so the caller's reconnect and failover logic is one.
 *
 * Only real MPEG-TS is passed on. Anything else (an HLS playlist, an error
 * page, whatever a playlist entry happens to point at) ends at once with
 * info.notTs, and the caller falls back to FFmpeg.
 */
function createProxyStream(input, outputStream, profile) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const idleMs = ((profile && profile.timeoutSeconds) || 15) * 1000;
  let bytes = 0;
  let ended = false;
  let stopping = false;
  let idle = null;
  const proc = { exitCode: null, signalCode: null, kill() { stopping = true; controller.abort(); return true; } };
  const end = (code, info = {}) => {
    if (ended) return;
    ended = true;
    clearTimeout(idle);
    proc.exitCode = code;
    outputStream.emit('videoEnd', code, { bytes, elapsedMs: Date.now() - startedAt, stderrTail: info.why || '', ...info });
  };
  const alive = () => {
    clearTimeout(idle);
    idle = setTimeout(() => controller.abort(new Error('the provider stopped sending')), idleMs);
  };

  (async () => {
    alive();
    const res = await fetch(input.url, { headers: { Accept: '*/*', ...iptvHeaders(input, profile) }, redirect: 'follow', signal: controller.signal });
    if (!res.ok || !res.body) {
      controller.abort();
      return end(1, { why: `HTTP ${res.status}` });
    }
    const reader = res.body.getReader();
    let held = [];
    let heldLen = 0;
    let checked = false;
    const send = async (chunk) => {
      bytes += chunk.length;
      if (!outputStream.write(chunk)) {
        await new Promise((resolve) => {
          const done = () => { outputStream.off('drain', done); outputStream.off('close', done); resolve(); };
          outputStream.once('drain', done);
          outputStream.once('close', done);
        });
      }
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      alive();
      if (stopping) break;
      if (!checked) {
        held.push(Buffer.from(value));
        heldLen += value.length;
        if (heldLen < 188 * 6) continue;
        const start = Buffer.concat(held);
        held = [];
        if (!looksLikeTs(start)) {
          controller.abort();
          return end(1, { notTs: true, why: 'not an MPEG-TS stream' });
        }
        checked = true;
        await send(start);
        continue;
      }
      await send(Buffer.from(value));
    }
    return end(checked ? 0 : 1, checked ? {} : { notTs: heldLen > 0, why: heldLen ? 'not an MPEG-TS stream' : 'the provider sent nothing' });
  })().catch((err) => end(stopping ? 0 : 1, { why: (controller.signal.reason && controller.signal.reason.message) || err.message }));

  return proc;
}

// What codecs a channel sends, asked once and remembered for a few hours.
// Resolves to ffprobe's stream list, or null when it can't be found out.
const probeCache = new Map(); // url → { at, streams }
const PROBE_TTL_MS = 6 * 3600 * 1000;

function probeIptv(input, profile) {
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
        ['-v', 'error', ...iptvInputArgs(input, profile && { ...profile, analyze: '' }), '-analyzeduration', String(PROBE_WINDOW_US), '-probesize', '4000000',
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

  // Once we have told it to stop (the viewer left, or changed channel) its
  // last words are "Broken pipe" and "Immediate exit requested". That is a
  // hang-up, not a fault, and it doesn't belong in the log as one.
  let stopping = false;
  let waitingSaid = false;
  proc.stderr.on('data', (d) => {
    if (stopping) return;
    for (const raw of d.toString().split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      if (KEYFRAME_WAIT_RE.test(line)) {
        if (!waitingSaid) {
          waitingSaid = true;
          console.log('[FFmpeg] Joined the stream between keyframes. Waiting for the next one before there is a picture.');
        }
        continue;
      }
      stderrTail = `${stderrTail}${line}\n`.slice(-2000);
      console.error('[FFmpeg]', line);
    }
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
    stopping = true;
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

module.exports = { createStream, createLiveStream, createLocalStream, createIptvStream, createProxyStream, probeIptv, browserPlan, sawPicture, KEYFRAME_WAIT_RE, iptvArgs, iptvOutputArgs, iptvHeaders, looksLikeTs };
