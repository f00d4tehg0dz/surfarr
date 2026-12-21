'use strict';

// Stream Manager: orchestrates the continuous playback queue for a channel.
//
// Playback order for each channel:
//   [seek to current position in video N] → video N → [commercial break] →
//   video N+1 → [commercial break] → video N+2 → ... (infinite loop)
//
// Each HTTP request to /stream/:channelId gets its own isolated pipeline.
// If the client disconnects, the FFmpeg process is killed immediately.
//
// Failure handling (what keeps a channel "just working"):
//   - yt-dlp says the video is gone            → mark isDead in db, never retried
//   - yt-dlp/ffmpeg fails for another reason   → remembered for 30 min, skipped
//   - FFmpeg exits almost immediately with ~0 bytes (403 from the CDN etc.)
//                                              → counts as a failure, not a
//                                                 successful "video ended"
//   - 5 consecutive failures                   → stream ends so the client can
//                                                 retry instead of hanging

const ytdlp = require('./ytdlp');
const ffmpeg = require('./ffmpeg');
const commercials = require('./commercials');
const breaks = require('./breaks');
const { isAllowedStreamUrl } = require('../iptv/m3u');
const iptvProfiles = require('../iptv/profiles');
const virtualClock = require('../channels/virtualClock');
const { getDb } = require('../db/lowdb');

// Active stream registry: channelId → Set<ChildProcess>
const activeProcs = new Map();

// videoId → expiry timestamp. Transient failures are skipped for a while so a
// channel doesn't hammer one broken video every time the queue wraps around.
const recentlyFailed = new Map();
const FAIL_TTL_MS = 30 * 60 * 1000;

// A video "played" if FFmpeg exited cleanly with output, ran for a while, or
// produced a meaningful amount of MPEG-TS. A CDN 403 / bad URL exits non-zero
// within a second with 0 bytes — that is the case we must NOT treat as "ended".
const MIN_SUCCESS_MS = 8000;
const MIN_SUCCESS_BYTES = 256 * 1024;
const MAX_CONSECUTIVE_ERRORS = 5;
// How far behind the guide a channel may run before it is put back on it.
// Under this, the next video starts from its beginning.
const LATE_TOLERANCE_MS = 30 * 1000;

function isRecentlyFailed(videoId) {
  const exp = recentlyFailed.get(videoId);
  if (!exp) return false;
  if (Date.now() > exp) {
    recentlyFailed.delete(videoId);
    return false;
  }
  return true;
}

function rememberFailure(videoId) {
  recentlyFailed.set(videoId, Date.now() + FAIL_TTL_MS);
  if (recentlyFailed.size > 5000) {
    const now = Date.now();
    for (const [id, exp] of recentlyFailed) if (exp < now) recentlyFailed.delete(id);
  }
}

// Debounced db.write so a burst of dead videos doesn't thrash the JSON file
let writeTimer = null;
function scheduleDbWrite() {
  if (writeTimer) return;
  writeTimer = setTimeout(async () => {
    writeTimer = null;
    try {
      await getDb().write();
    } catch (err) {
      console.error('[Stream] db write failed:', err.message);
    }
  }, 2000);
}

function markVideoDead(channel, videoId, reason) {
  const video = (channel.cachedVideos || []).find((v) => v.id === videoId);
  if (video && !video.isDead) {
    video.isDead = true;
    video.deadReason = String(reason || '').slice(0, 200);
    video.lastVerified = Date.now();
    scheduleDbWrite();
    console.warn(`[Stream] ${channel.id}: marked ${videoId} dead (${video.deadReason})`);
  }
}

function playableQueue(channel, count) {
  return virtualClock
    .getUpcomingQueue(channel, Date.now(), count)
    .filter((item) => item.video && item.video.id && !item.video.isDead && !isRecentlyFailed(item.video.id));
}

/**
 * Start streaming a channel to an HTTP response.
 *
 * @param {string} channelId
 * @param {import('http').ServerResponse} res
 */
async function startChannelStream(channelId, res, opts = {}) {
  const db = getDb();
  const channel = db.data.channels.find((c) => c.id === channelId);

  if (!channel) {
    return res.status(404).json({ error: 'Channel not found' });
  }

  if (!channel.enabled) {
    return res.status(403).json({ error: 'Channel is disabled' });
  }

  if (channel.isIptv) {
    return startIptvChannelStream(channel, res, opts);
  }

  if (channel.isLive) {
    return startLiveChannelStream(channel, res);
  }

  if (!channel.cachedVideos || channel.cachedVideos.length === 0) {
    return res.status(503).json({ error: 'No videos available for this channel. Run a sync first.' });
  }

  // Build the queue BEFORE setting headers — if empty we can still return a proper
  // JSON 503 rather than a 0-byte video/MP2T response (causes NS_BINDING_ABORTED).
  let queue = playableQueue(channel, 20);

  // Fallback: virtualClock needs a valid startEpoch and videos with duration > 0.
  // If it returns nothing, fall back to sequential playback so the channel is still
  // watchable even without full metadata.
  const sequential = !queue.length;
  if (sequential) {
    const playable = channel.cachedVideos.filter((v) => v && v.id && !v.isDead && !isRecentlyFailed(v.id));
    if (!playable.length) {
      return res.status(503).json({ error: 'No playable videos found. All videos are dead or failed recently.' });
    }
    queue = playable.slice(0, 20).map((v) => ({ video: v, seekSeconds: 0 }));
    console.warn(`[Stream] ${channelId}: virtualClock returned no queue (startEpoch or duration missing), falling back to sequential playback`);
  }

  // Safe to set MPEG-TS response headers now that we have content
  res.setHeader('Content-Type', 'video/MP2T');
  res.setHeader('Cache-Control', 'no-cache, no-store');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();

  if (!activeProcs.has(channelId)) {
    activeProcs.set(channelId, new Set());
  }

  let currentProc = null;
  let isClosed = false;
  let consecutiveErrors = 0;

  function cleanup() {
    if (isClosed) return;
    isClosed = true;
    if (currentProc) {
      try { currentProc.kill('SIGTERM'); } catch {}
      activeProcs.get(channelId)?.delete(currentProc);
      currentProc = null;
    }
  }

  res.on('close', cleanup);
  res.on('error', cleanup);

  function endStream() {
    cleanup();
    try { res.end(); } catch {}
  }

  function noteFailure(videoId, reason, permanent) {
    consecutiveErrors++;
    if (permanent) markVideoDead(channel, videoId, reason);
    else rememberFailure(videoId);
    console.error(`[Stream] ${channelId}: skipping ${videoId} — ${reason}`);
    if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      console.error(`[Stream] ${channelId}: ${MAX_CONSECUTIVE_ERRORS} consecutive failures — ending stream`);
      endStream();
      return false;
    }
    return true;
  }

  // What goes on air next. The schedule (virtualClock) is asked afresh at
  // every video, so a session that has been running for hours is still on the
  // programme the guide shows.
  //   - Tuning in: the video the clock says is on, from where the clock says.
  //   - After a video: the next one on the schedule, from its start, as long
  //     as that is on time or a little late (finding the video takes a few
  //     seconds, and nobody wants the opening clipped for that).
  //   - More than LATE_TOLERANCE_MS behind: back onto the clock, mid-video.
  //     Not on a channel with commercial breaks: breaks take time the guide
  //     doesn't have, and there the shows are kept whole instead.
  let previous = null;
  const cantPlay = (entry) => !entry || !entry.video || entry.video.isDead || isRecentlyFailed(entry.video.id);
  const after = (entry) => {
    const pair = virtualClock.getUpcomingQueue(channel, entry.start, 2);
    return pair.length === 2 && pair[0].video.id === entry.video.id ? pair[1] : null;
  };
  function choose() {
    const now = Date.now();
    let entry = null;
    let seek = 0;
    const successor = previous ? after(previous) : null;
    if (successor && (now - successor.start <= LATE_TOLERANCE_MS || breaks.wantsBreaks(channel))) {
      entry = successor;
    } else {
      entry = virtualClock.getUpcomingQueue(channel, now, 1)[0] || null;
      seek = entry ? entry.seekSeconds : 0;
      if (previous && entry) {
        console.log(`[Stream] ${channelId}: ${Math.round((now - (successor ? successor.start : now)) / 1000)}s behind the guide, rejoining it at "${entry.video.title || entry.video.id}" ${seek}s in`);
      }
      // Not worth finding a video for its last few seconds
      if (entry && entry.video.duration - seek <= 10) {
        entry = after(entry);
        seek = 0;
      }
    }
    for (let skipped = 0; entry && cantPlay(entry) && skipped < 50; skipped++) {
      entry = after(entry);
      seek = 0;
    }
    if (cantPlay(entry)) return null;
    previous = entry;
    return { video: entry.video, seekSeconds: seek, chosenAt: now };
  }

  async function playNext() {
    if (isClosed) return;

    const item = sequential ? queue.shift() : choose();
    if (!item) {
      console.warn(`[Stream] ${channelId}: nothing left to play`);
      endStream();
      return;
    }

    if (item.video.isDead || isRecentlyFailed(item.video.id)) {
      setImmediate(playNext);
      return;
    }

    // Commercial break before the video (except when joining mid-video):
    // bumper → commercials → bumper from the channel's lists (breaks.js),
    // with the files in the commercials folder standing in when no list has
    // commercials.
    if (item.seekSeconds === 0 && breaks.wantsBreaks(channel)) {
      try {
        const localFiles = await commercials.getCommercialBreak(channelId, Date.now());
        for (const part of breaks.planBreak(breaks.poolFor(channel, db), { localFiles })) {
          if (isClosed) return;
          if (part.kind === 'local') await playLocalFile(part.path);
          else await playClip(part.video);
        }
      } catch {
        // A break that fails is skipped — on with the show
      }
    }

    if (isClosed) return;

    let resolved;
    try {
      resolved = await ytdlp.resolveYouTubeUrl(item.video.id, db.data.settings.streamQuality);
    } catch (err) {
      if (isClosed) return;
      if (err.code === 'SPAWN') {
        // Nothing will work without yt-dlp — fail fast and loudly.
        console.error(`[Stream] ${err.message}`);
        endStream();
        return;
      }
      if (noteFailure(item.video.id, err.message, !!err.permanent)) setImmediate(playNext);
      return;
    }

    if (isClosed) return;

    // Joining mid-video: the clock has moved on while the video was being found
    let seek = item.seekSeconds || 0;
    if (seek > 0 && item.chosenAt) {
      seek = Math.min(seek + Math.round((Date.now() - item.chosenAt) / 1000), Math.max(0, Math.floor(item.video.duration) - 1));
    }
    const proc = ffmpeg.createStream(resolved, seek, res);
    currentProc = proc;
    activeProcs.get(channelId).add(proc);

    res.once('videoEnd', (code, info = {}) => {
      activeProcs.get(channelId)?.delete(proc);
      if (currentProc === proc) currentProc = null;
      if (isClosed) return;

      const played = (code === 0 && info.bytes > 0) || info.elapsedMs >= MIN_SUCCESS_MS || info.bytes >= MIN_SUCCESS_BYTES;
      if (played) {
        consecutiveErrors = 0;
        setImmediate(playNext);
        return;
      }
      const reason = `ffmpeg exited ${code} after ${info.elapsedMs}ms / ${info.bytes}B ${info.stderrTail ? '— ' + info.stderrTail.trim().split('\n').pop() : ''}`;
      if (noteFailure(item.video.id, reason, false)) setImmediate(playNext);
    });
  }

  // One clip of a break (YouTube / archive.org). Never fatal: a clip that
  // won't play is skipped, and one that is gone for good is not picked again.
  function playClip(video) {
    return new Promise((resolve) => {
      if (isClosed || !video || !video.id || isRecentlyFailed(video.id)) return resolve();
      ytdlp
        .resolveYouTubeUrl(video.id, db.data.settings.streamQuality)
        .then((resolved) => {
          if (isClosed) return resolve();
          const proc = ffmpeg.createStream(resolved, 0, res);
          currentProc = proc;
          activeProcs.get(channelId).add(proc);
          res.once('videoEnd', () => {
            activeProcs.get(channelId)?.delete(proc);
            if (currentProc === proc) currentProc = null;
            resolve();
          });
        })
        .catch((err) => {
          if (err.permanent) {
            video.isDead = true;
            scheduleDbWrite();
          } else {
            rememberFailure(video.id);
          }
          console.warn(`[Stream] ${channelId}: break clip ${video.id} skipped — ${err.message}`);
          resolve();
        });
    });
  }

  function playLocalFile(filePath) {
    return new Promise((resolve) => {
      if (isClosed) return resolve();
      const proc = ffmpeg.createLocalStream(filePath, res);
      currentProc = proc;
      activeProcs.get(channelId).add(proc);

      res.once('videoEnd', () => {
        activeProcs.get(channelId)?.delete(proc);
        if (currentProc === proc) currentProc = null;
        resolve();
      });
    });
  }

  // Kick off the stream
  playNext();
}

// ---------------------------------------------------------------------------
// Live channels (24/7 YouTube streams)
//
// No queue, no clock: resolve the live HLS URL, relay it, and if the relay
// drops (YouTube rotates segments/URLs every few hours) re-resolve and
// reconnect. Copy mode first; if copy dies immediately the channel is
// remembered as needing a transcode.
// ---------------------------------------------------------------------------
const liveNeedsTranscode = new Set();
const LIVE_MAX_RETRIES = 6;
const LIVE_RETRY_DELAY_MS = 4000;

async function startLiveChannelStream(channel, res) {
  const db = getDb();
  const channelId = channel.id;

  if (!channel.liveVideoId) {
    return res.status(503).json({ error: 'Live channel has no stream ID yet. Run a sync.' });
  }
  // Always re-check on tune: the stored online flag can be stale (it comes
  // from the API's last check), and a 24/7 stream is usually back up.
  // Resolve BEFORE sending headers so an offline stream is a clean 503
  let resolved;
  try {
    resolved = await ytdlp.resolveLiveUrl(channel.liveVideoId, db.data.settings.streamQuality, channel.liveYoutubeChannel);
  } catch (err) {
    console.error(`[Live] ${channelId}: ${err.message}`);
    if (err.code === 'OFFLINE') {
      channel.liveOnline = false;
      scheduleDbWrite();
    }
    return res.status(err.code === 'SPAWN' ? 500 : 503).json({ error: err.message, code: err.code || 'OTHER' });
  }

  // Stream ID rotated? Remember the new one so the guide/player follow.
  if (resolved.videoId && resolved.videoId !== channel.liveVideoId) {
    console.log(`[Live] ${channelId}: stream ID ${channel.liveVideoId} → ${resolved.videoId}`);
    channel.liveVideoId = resolved.videoId;
    channel.liveUrl = `https://www.youtube.com/live/${resolved.videoId}`;
    channel.cachedVideos = [{ id: resolved.videoId, title: resolved.title || channel.name, description: '', duration: 0, thumbnailUrl: channel.thumbnailUrl || '', isLive: true, isDead: false, lastVerified: Date.now() }];
    scheduleDbWrite();
  }
  channel.liveOnline = true;
  if (resolved.title && channel.cachedVideos[0]) channel.cachedVideos[0].title = resolved.title;

  res.setHeader('Content-Type', 'video/MP2T');
  res.setHeader('Cache-Control', 'no-cache, no-store');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();

  if (!activeProcs.has(channelId)) activeProcs.set(channelId, new Set());

  let currentProc = null;
  let isClosed = false;
  let retries = 0;

  function cleanup() {
    if (isClosed) return;
    isClosed = true;
    if (currentProc) {
      try { currentProc.kill('SIGTERM'); } catch {}
      activeProcs.get(channelId)?.delete(currentProc);
      currentProc = null;
    }
  }
  res.on('close', cleanup);
  res.on('error', cleanup);

  function relay(source) {
    if (isClosed) return;
    const mode = liveNeedsTranscode.has(channelId) ? 'transcode' : 'copy';
    const proc = ffmpeg.createLiveStream(source, res, mode);
    currentProc = proc;
    activeProcs.get(channelId).add(proc);

    res.once('videoEnd', async (code, info = {}) => {
      activeProcs.get(channelId)?.delete(proc);
      if (currentProc === proc) currentProc = null;
      if (isClosed) return;

      const ranOk = info.elapsedMs >= 20000 || info.bytes >= 2 * 1024 * 1024 || (code === 0 && info.bytes >= 64 * 1024);
      if (ranOk) retries = 0;

      // Copy mode died at once with an error → this stream needs a transcode
      if (!ranOk && mode === 'copy' && (code !== 0 || info.bytes < 64 * 1024)) {
        console.warn(`[Live] ${channelId}: stream-copy failed (${(info.stderrTail || '').trim().split('\n').pop() || 'exit ' + code}) — switching to transcode`);
        liveNeedsTranscode.add(channelId);
      } else if (!ranOk) {
        retries++;
      }

      if (retries >= LIVE_MAX_RETRIES) {
        console.error(`[Live] ${channelId}: ${LIVE_MAX_RETRIES} consecutive failures — ending stream`);
        cleanup();
        try { res.end(); } catch {}
        return;
      }

      // Re-resolve: YouTube live URLs expire, and the stream may have rotated IDs
      await new Promise((r) => setTimeout(r, ranOk ? 500 : LIVE_RETRY_DELAY_MS));
      if (isClosed) return;
      try {
        const next = await ytdlp.resolveLiveUrl(channel.liveVideoId, db.data.settings.streamQuality, channel.liveYoutubeChannel);
        if (next.videoId && next.videoId !== channel.liveVideoId) {
          channel.liveVideoId = next.videoId;
          channel.liveUrl = `https://www.youtube.com/live/${next.videoId}`;
          if (channel.cachedVideos[0]) channel.cachedVideos[0].id = next.videoId;
          scheduleDbWrite();
        }
        relay(next);
      } catch (err) {
        console.error(`[Live] ${channelId}: reconnect failed — ${err.message}`);
        if (err.code === 'OFFLINE') {
          channel.liveOnline = false;
          scheduleDbWrite();
          cleanup();
          try { res.end(); } catch {}
          return;
        }
        retries++;
        if (!isClosed) setTimeout(() => { if (!isClosed) relay(source); }, LIVE_RETRY_DELAY_MS);
      }
    });
  }

  relay(resolved);
}

// ---------------------------------------------------------------------------
// IPTV channels (direct HLS / MPEG-TS streams from an M3U playlist)
//
// Nothing to resolve and no clock: relay the URL (as MPEG-TS for tuners, or
// as MP4 for the dashboard's player, see ffmpeg.iptvOutputArgs). When it stops working move
// to the channel's next URL (failover) and come back round to the first. A
// URL that dies in copy mode gets one more go as a transcode.
//
// The channel's stream profile (iptv/profiles.js) decides the rest: the
// request headers, whether it is always converted, or whether its MPEG-TS
// is handed on without FFmpeg at all ("proxy").
// ---------------------------------------------------------------------------
const iptvNeedsTranscode = new Set(); // `${channelId}|${url}`
const iptvNotProxyable = new Set(); // `${channelId}|${url}`: not MPEG-TS, needs FFmpeg
const IPTV_RETRY_DELAY_MS = 1500;

function startIptvChannelStream(channel, res, opts = {}) {
  const channelId = channel.id;
  // "mp4" is for the dashboard's own player: a browser can't play MPEG-TS
  const mp4 = opts.format === 'mp4';
  const profile = iptvProfiles.get(getDb(), channel.iptvProfile);
  const streams = (channel.streamUrls || []).filter((s) => s && s.url && isAllowedStreamUrl(s.url));
  if (!streams.length) {
    return res.status(503).json({ error: 'This IPTV channel has no stream URL. Check its playlist.' });
  }
  // A browser is waiting on a spinner, so it gets fewer tries than a tuner
  const maxFails = mp4 ? streams.length + 1 : Math.max(6, streams.length * 2);

  res.setHeader('Content-Type', mp4 ? 'video/mp4' : 'video/MP2T');
  res.setHeader('Cache-Control', 'no-cache, no-store');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  // Tuners want the headers at once. For MP4 they go out with the first
  // bytes, so a channel that won't start can still answer with an error.
  if (!mp4) res.flushHeaders();

  if (!activeProcs.has(channelId)) activeProcs.set(channelId, new Set());

  let currentProc = null;
  let isClosed = false;
  let index = 0;
  let fails = 0;

  function cleanup() {
    if (isClosed) return;
    isClosed = true;
    if (currentProc) {
      try { currentProc.kill('SIGTERM'); } catch {}
      activeProcs.get(channelId)?.delete(currentProc);
      currentProc = null;
    }
  }
  res.on('close', cleanup);
  res.on('error', cleanup);

  function hangUp() {
    cleanup();
    try {
      // (Content-Type was set for the video; json() would keep it)
      if (!res.headersSent) res.status(503).type('json').json({ error: 'This channel is not answering right now.' });
      else res.end();
    } catch {}
  }

  async function relay() {
    if (isClosed) return;
    const input = streams[index % streams.length];
    const key = `${mp4 ? 'mp4|' : ''}${channelId}|${input.url}`;
    let mode = profile.mode === 'transcode' || iptvNeedsTranscode.has(key) ? 'transcode' : 'copy';
    let plan = null;
    let probed = false;
    if (mp4) {
      // Pass through what a browser can play, convert the rest
      if (mode === 'transcode') {
        plan = { video: 'transcode', audio: 'transcode' };
      } else {
        const seen = await ffmpeg.probeIptv(input, profile);
        // Only a look that got the picture's details lets FFmpeg skip its own
        probed = !!seen && ffmpeg.sawPicture(seen);
        plan = ffmpeg.browserPlan(seen);
        if (seen && !probed) {
          console.log(`[IPTV] ${channelId}: joined between keyframes, so the picture is converted and starts at the next keyframe. On some channels that is 10 seconds or more.`);
        }
      }
      if (isClosed) return;
      if (plan.video !== 'copy' && plan.audio !== 'copy') mode = 'transcode'; // nothing gentler left to try
    }
    // "proxy": the provider's MPEG-TS goes to the tuner as it is. A browser
    // can't take MPEG-TS, and an HLS address isn't one, so those use FFmpeg.
    const proxied = !mp4 && profile.mode === 'proxy' && /^https?:\/\//i.test(input.url) && !/\.m3u8(\?|#|$)/i.test(input.url) && !iptvNotProxyable.has(key);
    if (proxied) mode = 'proxy';
    const proc = proxied
      ? ffmpeg.createProxyStream(input, res, profile)
      : ffmpeg.createIptvStream(input, res, mode, mp4 ? { container: 'mp4', plan, profile, probed } : { profile });
    currentProc = proc;
    activeProcs.get(channelId).add(proc);

    res.once('videoEnd', (code, info = {}) => {
      activeProcs.get(channelId)?.delete(proc);
      if (currentProc === proc) currentProc = null;
      if (isClosed) return;

      const ranOk = info.elapsedMs >= 20000 || info.bytes >= 2 * 1024 * 1024;

      // Proxy was asked for but this address isn't plain MPEG-TS: FFmpeg, at once
      if (info.notTs) {
        iptvNotProxyable.add(key);
        console.log(`[IPTV] ${channelId}: not an MPEG-TS stream, so it can't be proxied. Using FFmpeg for it.`);
        setImmediate(next);
        return;
      }

      // A second MP4 can't be joined onto one that has started: hang up, and
      // the player tunes in again (as a full conversion if this one died young).
      if (mp4 && info.bytes > 0) {
        if (!ranOk && mode === 'copy') iptvNeedsTranscode.add(key);
        hangUp();
        return;
      }

      if (ranOk) {
        // It was playing and dropped: reconnect to the same URL first
        fails = 0;
      } else {
        fails++;
        const why = (info.stderrTail || '').trim().split('\n').pop() || `exit ${code}`;
        // Died at once in copy mode: next time round, try this URL as a transcode
        if (mode === 'copy' && (code !== 0 || info.bytes < 64 * 1024)) iptvNeedsTranscode.add(key);
        if (fails >= maxFails) {
          console.error(`[IPTV] ${channelId}: no stream URL is working (${why}) — ending stream`);
          hangUp();
          return;
        }
        if (streams.length > 1) {
          const from = (index % streams.length) + 1;
          index++;
          console.warn(`[IPTV] ${channelId}: stream ${from}/${streams.length} failed (${why}) — switching to ${(index % streams.length) + 1}/${streams.length}`);
        } else {
          console.warn(`[IPTV] ${channelId}: stream failed (${why}) — retrying${mode === 'copy' ? ' with a transcode' : ''}`);
        }
      }
      setTimeout(next, ranOk ? 500 : IPTV_RETRY_DELAY_MS);
    });
  }

  function next() {
    relay().catch((err) => {
      console.error(`[IPTV] ${channelId}: ${err.message}`);
      hangUp();
    });
  }

  next();
}

function getActiveStreamCount() {
  let count = 0;
  for (const set of activeProcs.values()) {
    count += set.size;
  }
  return count;
}

function getRecentlyFailedCount() {
  let n = 0;
  for (const id of recentlyFailed.keys()) if (isRecentlyFailed(id)) n++;
  return n;
}

/**
 * Stop every running stream (shutdown). Returns how many were stopped.
 */
function stopAll() {
  let n = 0;
  for (const procs of activeProcs.values()) {
    for (const proc of procs) {
      try { proc.kill('SIGTERM'); n++; } catch { /* already gone */ }
    }
  }
  return n;
}

module.exports = { startChannelStream, getActiveStreamCount, getRecentlyFailedCount, markVideoDead, stopAll };
