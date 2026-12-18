#!/usr/bin/env node
'use strict';

/**
 * SurfArr Live Channel Importer
 *
 * Reads yaml/live-channels.yaml (24/7 YouTube live streams), resolves each
 * stream's title / YouTube channel / thumbnail / online status with yt-dlp and
 * upserts it into MongoDB as a LiveChannel. The API then serves them from
 * /live and /config.liveChannels, and every SurfArr instance picks them up
 * on its next sync.
 *
 * Usage:
 *   node scripts/import-live.js                 # import + refresh all
 *   node scripts/import-live.js --dry-run       # resolve only, no DB writes
 *   node scripts/import-live.js --check         # only refresh isOnline/videoId of existing channels
 *   node scripts/import-live.js --prune         # also retire streams that ended for good: their line is
 *                                               # commented out in the YAML and the channel is switched off
 *   node scripts/import-live.js --unknown-online  # channels YouTube gave no answer for count as online
 *   node scripts/import-live.js --file other.yaml
 *
 * A channel whose line is no longer in the YAML is switched off (a full
 * import only, not --check or --file).
 *
 * When a stream has ended and the YAML entry (or the stored channel) carries
 * the YouTube channel handle, the importer looks for that channel's current
 * live stream (<channel>/live) and swaps the video ID automatically.
 *
 * Requirements: yt-dlp, MONGO_URI in api-server/.env or the environment
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const mongoose = require('mongoose');

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const checkOnly = args.includes('--check');
const doPrune = args.includes('--prune');
const unknownOnline = args.includes('--unknown-online');
const fileArg = args.includes('--file') ? args[args.indexOf('--file') + 1] : null;

const YTDLP_PATH = [process.env.YTDLP_PATH, ...(process.platform === 'win32' ? [path.join(__dirname, 'yt-dlp_x86.exe'), path.join(__dirname, 'yt-dlp.exe')] : []), 'yt-dlp']
  .find((p) => p && (p === 'yt-dlp' || fs.existsSync(p)));
// Modern YouTube needs a JS runtime; without it yt-dlp fails format selection
// and every stream looked "offline".
const NODE_MAJOR = parseInt(process.versions.node, 10);
const JS_RUNTIME = process.env.YTDLP_JS_RUNTIME === 'none' ? []
  : ['--js-runtimes', NODE_MAJOR >= 22 ? `node:${process.execPath}` : 'node'];
const COOKIES_PATH = process.env.YTDLP_COOKIES || '';
const API_ROOT = path.resolve(__dirname, '..');
const YAML_DIR = process.env.YAML_DIR ? path.resolve(process.env.YAML_DIR) : path.join(API_ROOT, 'yaml');
const YAML_PATH = fileArg
  ? [path.resolve(fileArg), path.resolve(YAML_DIR, fileArg)].find((p) => fs.existsSync(p)) || path.resolve(YAML_DIR, fileArg)
  : path.join(YAML_DIR, 'live-channels.yaml');
const FIRST_CHANNEL_NUMBER = 200;

const liveChannelSchema = new mongoose.Schema(
  {
    slug: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    description: { type: String, default: '' },
    videoId: { type: String, required: true },
    url: { type: String, default: '' },
    youtubeChannel: { type: String, default: '' },
    channelNumber: { type: Number, required: true, unique: true },
    category: { type: String, default: 'Live' },
    tags: [String],
    icon: { type: String, default: '' },
    thumbnailUrl: { type: String, default: '' },
    uploader: { type: String, default: '' },
    enabled: { type: Boolean, default: true },
    isOnline: { type: Boolean, default: true },
    lastChecked: { type: Date, default: null },
  },
  { timestamps: true }
);
const LiveChannel = mongoose.model('LiveChannel', liveChannelSchema);

function slugify(str) {
  return String(str).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}

function extractVideoId(url) {
  const m =
    url.match(/\/live\/([A-Za-z0-9_-]{11})/) ||
    url.match(/[?&]v=([A-Za-z0-9_-]{11})/) ||
    url.match(/youtu\.be\/([A-Za-z0-9_-]{11})/) ||
    url.match(/\/embed\/([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

// "200 - Name - URL" | "Name - URL" | "URL"
function parseLiveYaml(filePath) {
  const entries = [];
  let nextNumber = FIRST_CHANNEL_NUMBER;
  for (const raw of fs.readFileSync(filePath, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const urlMatch = line.match(/https?:\/\/\S+/);
    if (!urlMatch) continue;
    const url = urlMatch[0];
    let before = line.slice(0, line.indexOf(url)).replace(/\s*-\s*$/, '').trim();
    let channelNumber = null;
    const num = before.match(/^(\d{3,4})\s*(?:-\s*)?/);
    if (num) {
      channelNumber = parseInt(num[1], 10);
      before = before.slice(num[0].length).trim();
    }
    if (channelNumber === null) channelNumber = nextNumber;
    nextNumber = Math.max(nextNumber, channelNumber + 1);

    const videoId = extractVideoId(url);
    const isChannelUrl = !videoId && /youtube\.com\/(@|channel\/|c\/|user\/)/.test(url);
    if (!videoId && !isChannelUrl) {
      console.warn(`  ⚠ skipping unrecognised URL: ${url}`);
      continue;
    }
    entries.push({ url, videoId, isChannelUrl, name: before || null, channelNumber });
  }
  return entries;
}

function runYtdlp(url) {
  return new Promise((resolve) => {
    const cookieArgs = COOKIES_PATH ? ['--cookies', COOKIES_PATH] : [];
    const proc = spawn(YTDLP_PATH, [
      ...cookieArgs,
      ...JS_RUNTIME,
      '--dump-single-json', '--skip-download', '--no-playlist', '--no-warnings',
      // metadata only — never fail because no format matched
      '--ignore-no-formats-error',
      url,
    ], { windowsHide: true });
    let out = '';
    let err = '';
    proc.stdout.on('data', (d) => (out += d));
    proc.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => proc.kill(), 90000);
    proc.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 || !out.trim()) return resolve({ ok: false, error: err.trim().split('\n').pop() || `exit ${code}` });
      try {
        resolve({ ok: true, info: JSON.parse(out) });
      } catch {
        resolve({ ok: false, error: 'unparseable JSON' });
      }
    });
  });
}

// Resolve a stream: returns { videoId, title, uploader, channelHandle, thumbnail, isLive, description }
async function resolveStream(url) {
  const r = await runYtdlp(url);
  if (!r.ok) return { ok: false, error: r.error };
  const info = r.info;
  const handle = info.uploader_id && info.uploader_id.startsWith('@') ? info.uploader_id : info.channel_url || '';
  return {
    ok: true,
    videoId: info.id,
    title: info.title || '',
    uploader: info.channel || info.uploader || '',
    channelHandle: handle,
    channelUrl: info.channel_url || (handle ? `https://www.youtube.com/${handle}` : ''),
    thumbnail: info.thumbnail || '',
    isLive: info.live_status === 'is_live' || info.is_live === true,
    liveStatus: info.live_status || (info.is_live ? 'is_live' : 'unknown'),
    description: (info.description || '').slice(0, 300),
  };
}

// Second opinion from the watch page when yt-dlp can't tell (it returns no
// live_status when YouTube holds back the player data, e.g. on a bot check).
// → true (live), false (ended), null (still can't tell)
async function pageSaysLive(videoId) {
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${videoId}&hl=en`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.8',
        Cookie: 'CONSENT=YES+cb; SOCS=CAI',
      },
      signal: AbortSignal.timeout(15000),
    });
    const html = await res.text();
    if (!/"videoDetails":\{"videoId":"[\w-]{11}"/.test(html)) return null;
    if (/"isLiveNow":true/.test(html) || /"isLive":true/.test(html)) return true;
    if (/"isLiveNow":false/.test(html) || /"isLiveContent":false/.test(html)) return false;
    return null;
  } catch {
    return null;
  }
}

// YouTube said in so many words that the stream is over
const ENDED_STATUSES = new Set(['was_live', 'post_live', 'not_live']);

// Comment out the lines of streams that have ended for good, so the next
// import doesn't keep checking them.
function pruneYaml(filePath, ended) {
  const numbers = new Set(ended.map((e) => e.channelNumber));
  const ids = new Set(ended.map((e) => e.videoId).filter(Boolean));
  const today = new Date().toISOString().slice(0, 10);
  const raw = fs.readFileSync(filePath, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  let n = 0;
  const out = raw.split(/\r?\n/).map((line) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return line;
    const num = (t.match(/^(\d{3,4})\s*-/) || [])[1];
    const id = extractVideoId((t.match(/https?:\/\/\S+/) || [''])[0]);
    if ((num && numbers.has(parseInt(num, 10))) || (!num && id && ids.has(id))) {
      n++;
      return `# ended ${today}: ${t}`;
    }
    return line;
  });
  if (n) fs.writeFileSync(filePath, out.join(eol));
  return n;
}

// A channel's "/live" URL redirects to its current stream (if any)
async function findCurrentStream(channelUrl) {
  if (!channelUrl) return null;
  const r = await resolveStream(channelUrl.replace(/\/+$/, '') + '/live');
  return r.ok && r.isLive ? r : null;
}

async function main() {
  console.log(`📡 SurfArr live channel importer — ${isDryRun ? 'DRY RUN' : checkOnly ? 'CHECK' : 'IMPORT'}`);
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/retroarr';
  if (!isDryRun) await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });

  let entries = [];
  if (checkOnly) {
    const existing = isDryRun ? [] : await LiveChannel.find({}).lean();
    entries = existing.map((l) => ({
      url: l.url || `https://www.youtube.com/live/${l.videoId}`,
      videoId: l.videoId,
      name: l.name,
      channelNumber: l.channelNumber,
      slug: l.slug,
      youtubeChannel: l.youtubeChannel,
      prevOnline: l.isOnline,
    }));
  } else {
    if (!fs.existsSync(YAML_PATH)) {
      console.error(`❌ ${YAML_PATH} not found`);
      process.exit(1);
    }
    entries = parseLiveYaml(YAML_PATH);
  }
  if (!checkOnly && !isDryRun) {
    const prev = new Map((await LiveChannel.find({}).lean()).map((l) => [l.channelNumber, l.isOnline]));
    for (const e of entries) e.prevOnline = prev.get(e.channelNumber);
  }
  console.log(`   yt-dlp: ${YTDLP_PATH}`);
  console.log(`   ${entries.length} live channel(s) to process\n`);

  let online = 0;
  const ended = [];   // over, and the channel has no new stream
  const unknown = []; // YouTube wouldn't say
  for (const e of entries) {
    console.log(`▶ CH ${e.channelNumber} ${e.name || e.url}`);
    let resolved = await resolveStream(e.isChannelUrl ? e.url.replace(/\/+$/, '') + '/live' : e.url);

    if (!resolved.ok) {
      console.log(`   ✗ yt-dlp: ${resolved.error} — status unknown, keeping previous state`);
    } else if (!resolved.isLive) {
      // Three answers, not two: live, ended, or "YouTube didn't say". Only
      // an explicit ended status may take a channel off the air.
      let state = ENDED_STATUSES.has(resolved.liveStatus) ? 'ended' : 'unknown';
      if (state === 'unknown') {
        const page = await pageSaysLive(resolved.videoId || e.videoId);
        if (page === true) {
          resolved.isLive = true;
          state = 'live';
          console.log('   ✓ yt-dlp gave no live status, the watch page says it is live');
        } else if (page === false) {
          state = 'ended';
        }
      }
      if (state !== 'live') {
        console.log(`   ⚠ stream is ${state === 'ended' ? 'over' : 'in an unknown state'} (${resolved.liveStatus}) — looking for the channel's current stream`);
        const current = await findCurrentStream(resolved.channelUrl || e.youtubeChannel);
        if (current) {
          console.log(`   ↪ found current stream ${current.videoId} "${current.title}"`);
          resolved = current;
        } else if (state === 'ended') {
          ended.push({ channelNumber: e.channelNumber, name: e.name || resolved.uploader || '', videoId: resolved.videoId || e.videoId, why: resolved.liveStatus });
        } else {
          unknown.push({ channelNumber: e.channelNumber, name: e.name || resolved.uploader || '' });
          resolved.statusUnknown = true;
        }
      }
    }

    const name = e.name || (resolved.ok ? resolved.uploader || resolved.title : null) || `Live ${e.channelNumber}`;
    const slug = e.slug || slugify(name);
    const doc = {
      slug,
      name,
      description: resolved.ok ? resolved.title : '',
      videoId: resolved.ok ? resolved.videoId : e.videoId,
      url: `https://www.youtube.com/live/${resolved.ok ? resolved.videoId : e.videoId}`,
      youtubeChannel: resolved.ok ? resolved.channelUrl : e.youtubeChannel || '',
      channelNumber: e.channelNumber,
      thumbnailUrl: resolved.ok ? resolved.thumbnail : '',
      uploader: resolved.ok ? resolved.uploader : '',
      // Only an explicit "not live" from YouTube marks a channel offline. A
      // yt-dlp failure (network, bot check, old binary) says nothing about the
      // stream, so keep the previous state (default: online).
      // The same goes for a stream YouTube returned no live status for.
      isOnline: !resolved.ok || resolved.statusUnknown
        ? (unknownOnline ? true : e.prevOnline !== false)
        : resolved.isLive,
      lastChecked: new Date(),
    };
    if (doc.isOnline) online++;
    const mark = resolved.ok && resolved.statusUnknown ? (doc.isOnline ? '🟡 unknown, kept online' : '🟡 unknown, kept offline') : doc.isOnline ? '🟢 LIVE' : '🔴 offline';
    console.log(`   ${mark}  ${doc.name}  [${doc.videoId}]  ${doc.uploader ? '— ' + doc.uploader : ''}`);

    if (!doc.videoId) {
      console.log('   ✗ no video id — skipped');
      continue;
    }
    if (!isDryRun) {
      // The channel number in live-channels.yaml is the identity: update the
      // doc on that number (its slug may date from an older name) and keep its
      // slug so client channel IDs stay stable. A new channel whose slug is
      // already taken by another number gets the number appended.
      const existing = await LiveChannel.findOne({ channelNumber: e.channelNumber }).lean();
      if (existing) {
        doc.slug = existing.slug;
      } else if (await LiveChannel.exists({ slug })) {
        doc.slug = `${slug}-${e.channelNumber}`;
      }
      await LiveChannel.findOneAndUpdate(
        { channelNumber: e.channelNumber },
        // Listed in the YAML = wanted: a channel retired by --prune comes
        // back when its line does. --check leaves the switch alone.
        { $set: checkOnly ? doc : { ...doc, enabled: true }, $setOnInsert: checkOnly ? { enabled: true, category: 'Live', tags: [] } : { category: 'Live', tags: [] } },
        { upsert: true, new: true }
      );
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  console.log(`\n✅ ${entries.length} live channels processed, ${online} currently online${isDryRun ? ' (dry run — nothing written)' : ''}`);

  // A line taken out of the list takes the channel off the air. The stored
  // channel is switched off, not deleted, so it is back when its line is.
  // (Not with --file: that imports an extra list on top of the main one.)
  if (!checkOnly && !isDryRun && !fileArg && entries.length) {
    const listed = entries.map((e) => e.channelNumber);
    const dropped = await LiveChannel.find({ enabled: { $ne: false }, channelNumber: { $nin: listed } }).lean();
    if (dropped.length) {
      await LiveChannel.updateMany({ _id: { $in: dropped.map((d) => d._id) } }, { $set: { enabled: false, isOnline: false } });
      console.log(`\n⚫ ${dropped.length} no longer in ${path.basename(YAML_PATH)}, switched off:`);
      for (const d of dropped) console.log(`   CH ${d.channelNumber} ${d.name}`);
    }
  }

  if (unknown.length) {
    console.log(`\n🟡 ${unknown.length} with no answer from YouTube (state kept as it was): ${unknown.map((u) => u.channelNumber).join(', ')}`);
    console.log('   Usually a bot check on this server: set YTDLP_COOKIES, or run again later. --unknown-online puts them back on air.');
  }
  if (ended.length) {
    console.log(`\n🔴 ${ended.length} ended with no new stream on their channel:`);
    for (const x of ended) console.log(`   CH ${x.channelNumber} ${x.name} [${x.videoId}] (${x.why})`);
    if (!doPrune) {
      console.log('   Run with --prune to retire them (comments out their YAML lines, switches the channels off).');
    } else if (checkOnly) {
      console.log('   --prune needs the YAML, it does nothing with --check.');
    } else if (isDryRun) {
      console.log('   [dry run] --prune would retire these.');
    } else {
      const n = pruneYaml(YAML_PATH, ended);
      await LiveChannel.updateMany({ channelNumber: { $in: ended.map((x) => x.channelNumber) } }, { $set: { enabled: false, isOnline: false } });
      console.log(`   Retired ${ended.length}: ${n} line(s) commented out in ${path.basename(YAML_PATH)}, channels switched off.`);
    }
  }
  if (!isDryRun) await mongoose.disconnect();
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
