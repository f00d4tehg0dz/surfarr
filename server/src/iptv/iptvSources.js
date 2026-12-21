'use strict';

// IPTV sources: M3U playlists whose channels sit in the lineup next to the
// scheduled ones.
//
// A source is a small JSON file in the plugins folder. Write it by hand, or
// add it from the dashboard (Settings → IPTV), which writes the same file:
//
//   plugins/italy.json
//   {
//     "name": "Italian TV",
//     "iptv": "https://example.com/italy.m3u",     // URL, or a file in plugins/
//     "epg": "https://example.com/italy.xml.gz",   // optional XMLTV guide (or a list of up to 5)
//     "channelNumberStart": 1000,                  // where its numbers begin
//     "numberOffset": 1000,                        // optional: tvg-chno + offset
//     "keepNumbers": false,                        // optional: use tvg-chno as is
//     "group": "Italia",                           // optional: override group-title
//     "include": ["rai1.it", "Rai 2"],             // optional: only these channels
//     "epgMap": { "name:rai-1": "Rai1.it" },       // optional: guide channel picked by hand
//     "profile": "transcode",                      // optional: stream profile for the source
//     "profiles": { "name:rai-1": "proxy" },       // optional: …and for single channels
//     "removeFromNames": ["USA", "HD"],            // optional: taken out of every channel's name
//     "names": { "name:rai-1": "Rai Uno" }         // optional: a channel's name, set by hand
//   }
//
// A channel finds its guide by tvg-id, then by its exact name, then by its
// name with the country tag and "HD" taken off (see xmltv.js). "epgMap" is
// for the ones that still miss, and wins over all of it.
//
// The playlist is read at startup, on every sync and every few hours. What it
// held last time is kept in db.json, so a playlist host being down never
// takes the channels off the air, and a channel keeps its number for good.
//
// IPTV channels are live channels: no schedule, no commercial breaks, no
// content filter. FFmpeg relays the stream (see streamManager.js).

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { Readable } = require('stream');
const { parseM3u, groupChannels, assignNumbers, playlistGuideUrls, slugify } = require('./m3u');
const { readGuide, decodeGuide, normName, fold } = require('./xmltv');
const profiles = require('./profiles');

const MAX_CHANNELS = parseInt(process.env.IPTV_MAX_CHANNELS, 10) || 500;
const MAX_PLAYLIST_BYTES = (parseInt(process.env.IPTV_MAX_PLAYLIST_MB, 10) || 20) * 1024 * 1024;
// A guide is read as a stream and never held whole, so this only stops a
// download that never ends. A national guide is 60 MB and more, gzipped.
const MAX_GUIDE_BYTES = (parseInt(process.env.IPTV_EPG_MAX_MB, 10) || 500) * 1024 * 1024;
const GUIDE_TIMEOUT_MS = 5 * 60 * 1000;
const GUIDE_HOURS = 48;
const MAX_GUIDES = 5; // guide files per source
const MAX_MAP = 5000;
const PREVIEW_MAX = 5000; // most channels sent to the dashboard for picking
const MAX_INCLUDE = 5000;
const MAX_REMOVE = 20; // bits of text taken out of every name
const MAX_NAME = 80;
const USER_AGENT = 'SurfArr (+https://github.com/f00d4tehg0dz/surfarr)';

// Guide data lives in memory only: it is short-lived and re-read on every
// refresh.  sourceId → {
//   programmes: Map<channel key, programme[]>,
//   matched:    Map<channel key, { id, name, how }>   which guide channel, and how it was found
//   channels:   [{ id, name }]                        every channel the guides have (for picking by hand)
//   errors:     [string]                              guides that could not be read
// }
const guides = new Map();
// Why a source's last read failed (for the dashboard).  sourceId → message
const lastErrors = new Map();

const isHttp = (s) => /^https?:\/\//i.test(String(s || ''));
const lower = (s) => String(s || '').trim().toLowerCase();

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// What is left at the ends of a name once a country tag is taken out:
// "USA- FXX" → "- FXX", "[USA] CNN" → "[] CNN"
const SEPARATORS = /^[\s\-|:•·_/,.✦★⭐►▶»]+|[\s\-|:•·_/,.✦★⭐►▶«]+$/gu;

/**
 * A channel name with each bit of `remove` taken off its front or its end,
 * where it stands as a word of its own (any case), and the separators left
 * behind tidied away. "USA- FXX" with ["USA"] → "FXX". Only the ends, so
 * "USA- USA Network" keeps the channel's own name. A name that would be
 * left empty stays as it was.
 */
function cleanName(name, remove) {
  const original = String(name || '');
  if (!remove || !remove.length) return original;
  let out = original;
  for (const text of remove) {
    if (!text) continue;
    const t = escapeRe(text);
    out = out
      .replace(SEPARATORS, '')
      .replace(new RegExp(`^[\\s\\[(]*${t}(?:[\\])]|(?=$|[^\\p{L}\\p{N}]))`, 'iu'), '')
      .replace(SEPARATORS, '')
      .replace(new RegExp(`(^|[^\\p{L}\\p{N}])[\\[(]?${t}[\\])]?\\s*$`, 'iu'), '$1')
      .replace(SEPARATORS, '');
  }
  out = out.replace(/\s{2,}/g, ' ').trim();
  return out || original;
}

/** The name a channel goes by: set by hand, else the playlist's with the source's removals. */
function displayName(src, key, playlistName) {
  const own = src.names && src.names[key];
  return (own && own.trim()) || cleanName(playlistName, src.removeFromNames);
}

/** Every IPTV source file in the plugins folder. */
function loadSources(dir = config.pluginsDir) {
  if (!dir || !fs.existsSync(dir)) return [];
  const sources = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
    let cfg;
    try {
      cfg = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch {
      continue; // pluginLoader reports broken JSON
    }
    const playlist = cfg && (cfg.iptv || cfg.m3u);
    if (!playlist || typeof playlist !== 'string') continue;
    const id = slugify(file.replace(/\.json$/i, '')) || 'iptv';
    const num = (v) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : undefined);
    const include = Array.isArray(cfg.include) ? cfg.include.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()) : [];
    const epgs = (Array.isArray(cfg.epg) ? cfg.epg : [cfg.epg])
      .filter((v) => typeof v === 'string' && v.trim())
      .slice(0, MAX_GUIDES)
      .map((v) => (isHttp(v) ? v.trim() : path.resolve(dir, v.trim())));
    const strings = (obj) => {
      const out = {};
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) for (const [k, v] of Object.entries(obj)) if (typeof v === 'string') out[k] = v.trim();
      return out;
    };
    sources.push({
      id,
      file,
      raw: cfg,
      name: typeof cfg.name === 'string' && cfg.name.trim() ? cfg.name.trim() : id,
      playlist: isHttp(playlist) ? playlist.trim() : path.resolve(dir, playlist),
      epg: epgs[0] || null,
      epgs,
      epgMap: strings(cfg.epgMap),
      profile: profiles.isId(cfg.profile) ? cfg.profile : '',
      profiles: Object.fromEntries(Object.entries(strings(cfg.profiles)).filter(([, v]) => profiles.isId(v))),
      start: num(cfg.channelNumberStart) ?? num(cfg.channelNumber),
      offset: num(cfg.numberOffset),
      keep: cfg.keepNumbers === true,
      group: typeof cfg.group === 'string' ? cfg.group.trim() : '',
      removeFromNames: Array.isArray(cfg.removeFromNames) ? cfg.removeFromNames.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()).slice(0, MAX_REMOVE) : [],
      names: Object.fromEntries(Object.entries(strings(cfg.names)).filter(([, v]) => v).map(([k, v]) => [k, v.slice(0, MAX_NAME)])),
      include,
      enabled: cfg.enabled !== false,
    });
  }
  return sources;
}

/** Is this plugin JSON an IPTV source (so the plugin loader leaves it alone)? */
function isIptvConfig(cfg) {
  return !!cfg && typeof (cfg.iptv || cfg.m3u) === 'string';
}

// "include" names channels by tvg-id, by name, or by the key the dashboard
// uses ("id:rai1.it" / "name:rai-1"). Case does not matter.
function pickIncluded(channels, include) {
  if (!include || !include.length) return channels;
  const want = new Set(include.map(lower));
  return channels.filter((c) => want.has(lower(c.key)) || (c.tvgId && want.has(lower(c.tvgId))) || want.has(lower(c.name)));
}

async function readLocation(location, maxBytes) {
  if (!isHttp(location)) {
    const stat = fs.statSync(location);
    if (stat.size > maxBytes) throw new Error(`file is larger than ${Math.round(maxBytes / 1048576)} MB`);
    return fs.readFileSync(location);
  }
  const res = await fetch(location, {
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const declared = parseInt(res.headers.get('content-length') || '0', 10);
  if (declared > maxBytes) throw new Error(`larger than ${Math.round(maxBytes / 1048576)} MB`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error(`larger than ${Math.round(maxBytes / 1048576)} MB`);
  return buf;
}

// The same, as a stream: for guides, which can be far too big to hold.
async function openLocation(location, maxBytes) {
  const tooBig = () => new Error(`larger than ${Math.round(maxBytes / 1048576)} MB (IPTV_EPG_MAX_MB)`);
  if (!isHttp(location)) {
    if (fs.statSync(location).size > maxBytes) throw tooBig();
    return fs.createReadStream(location);
  }
  const res = await fetch(location, {
    headers: { 'User-Agent': USER_AGENT, Accept: '*/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(GUIDE_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!res.body) throw new Error('nothing came back');
  const body = Readable.fromWeb(res.body);
  return (async function* () {
    let seen = 0;
    try {
      for await (const chunk of body) {
        seen += chunk.length;
        if (seen > maxBytes) throw tooBig();
        yield chunk;
      }
    } finally {
      body.destroy();
    }
  })();
}

// Never the whole address in a message: it usually carries a login
function label(location) {
  try {
    return isHttp(location) ? new URL(location).hostname : path.basename(location);
  } catch {
    return 'guide';
  }
}

/**
 * Read a source's guides, in order, and settle which guide channel each
 * playlist channel gets. A later guide only fills in what the earlier ones
 * left open, or what it matches better.
 */
async function readGuides(locations, channels, map, opts = {}, extra = {}) {
  const open = opts.openLocation || (opts.readLocation ? (loc, max) => opts.readLocation(loc, max) : openLocation);
  const matched = new Map();
  const guideChannels = [];
  const ids = new Set();
  const errors = [];
  let read = 0;
  for (const location of locations) {
    try {
      const r = await readGuide(await open(location, MAX_GUIDE_BYTES), { channels, map, ...extra });
      read++;
      for (const [key, m] of r.matched) {
        const best = matched.get(key);
        const has = m.programmes.length > 0;
        if (!best || (has && !best.programmes.length) || (has === best.programmes.length > 0 && m.rank < best.rank)) matched.set(key, m);
      }
      for (const g of r.guideChannels) {
        const k = g.id.toLowerCase();
        if (ids.has(k) || guideChannels.length >= 60000) continue;
        ids.add(k);
        guideChannels.push(g);
      }
    } catch (err) {
      errors.push(`${label(location)}: ${err.code === 'ENOENT' ? 'no such file in the plugins folder' : err.message}`);
    }
  }
  return { matched, guideChannels, errors, read };
}

/**
 * Read the sources again and store the result in db.data.iptv.
 * Never throws: a source that fails keeps what it had.
 * opts.only: read just this source (the others keep what they have).
 * @returns {Promise<Array<{id, ok, channels, error?}>>}
 */
async function refresh(db, opts = {}) {
  const read = opts.readLocation || readLocation;
  const sources = (opts.sources || loadSources()).filter((s) => s.enabled);
  db.data.iptv = db.data.iptv && typeof db.data.iptv === 'object' ? db.data.iptv : {};
  const report = [];

  for (const src of sources) {
    if (opts.only && src.id !== opts.only) continue;
    const prev = db.data.iptv[src.id] || { numbers: {}, channels: [] };
    try {
      const text = decodeGuide(await read(src.playlist, MAX_PLAYLIST_BYTES)); // some hosts hand the playlist out gzipped
      let channels = groupChannels(parseM3u(text));
      if (!channels.length) throw new Error('no playable channels in the playlist');
      if (src.include.length) {
        channels = pickIncluded(channels, src.include);
        if (!channels.length) throw new Error('none of the chosen channels are in the playlist any more');
      }
      if (channels.length > MAX_CHANNELS) {
        console.warn(`[IPTV] ${src.name}: ${channels.length} channels, keeping the first ${MAX_CHANNELS} (IPTV_MAX_CHANNELS)`);
        channels = channels.slice(0, MAX_CHANNELS);
      }
      const numbers = prev.numbers || {};
      const assigned = assignNumbers(channels, { numbers, start: src.start, offset: src.offset, keep: src.keep });
      db.data.iptv[src.id] = {
        name: src.name,
        fetchedAt: new Date().toISOString(),
        numbers,
        channels: channels.map((c) => ({
          key: c.key,
          name: c.name,
          tvgId: c.tvgId,
          ...(c.tvgName && c.tvgName !== c.name ? { tvgName: c.tvgName } : {}),
          logo: /^https?:\/\//i.test(c.logo) ? c.logo : '',
          group: src.group || c.group || src.name,
          channelNumber: assigned.get(c.key),
          streams: c.streams,
          ...(src.profiles[c.key] || src.profile ? { profile: src.profiles[c.key] || src.profile } : {}),
        })),
      };
      lastErrors.delete(src.id);
      report.push({ id: src.id, ok: true, channels: channels.length });
      console.log(`[IPTV] ${src.name}: ${channels.length} channels`);
    } catch (err) {
      lastErrors.set(src.id, err.message);
      report.push({ id: src.id, ok: false, channels: (prev.channels || []).length, error: err.message });
      console.warn(`[IPTV] ${src.name}: could not read the playlist (${err.message})${(prev.channels || []).length ? ' — keeping the channels from last time' : ''}`);
    }

    // Names: the source's rules apply to what was just read and to what was
    // kept from last time alike, so changing them needs no fresh read
    const kept = db.data.iptv[src.id];
    if (kept && Array.isArray(kept.channels)) {
      for (const c of kept.channels) {
        const playlistName = c.sourceName || c.name;
        c.name = displayName(src, c.key, playlistName);
        if (c.name !== playlistName) c.sourceName = playlistName;
        else delete c.sourceName;
      }
    }

    // The guide is matched on the playlist's own names, which is what guides go by
    const carried = ((db.data.iptv[src.id] || prev).channels || []).map((c) => (c.sourceName ? { ...c, name: c.sourceName } : c));
    if (src.epgs.length && carried.length) {
      const now = Date.now();
      const r = await readGuides(src.epgs, carried, src.epgMap, opts, { fromMs: now - 3600000, toMs: now + GUIDE_HOURS * 3600000 });
      for (const e of r.errors) console.warn(`[IPTV] ${src.name}: could not read the guide (${e})`);
      const before = guides.get(src.id);
      if (r.read || !before) {
        const programmes = new Map();
        const matched = new Map();
        for (const [key, m] of r.matched) {
          matched.set(key, { id: m.id, name: m.name, how: m.how });
          if (m.programmes.length) programmes.set(key, m.programmes);
        }
        guides.set(src.id, { programmes, matched, channels: r.guideChannels, errors: r.errors });
        if (r.read) console.log(`[IPTV] ${src.name}: guide for ${programmes.size}/${carried.length} channels`);
      } else {
        // Every guide failed: what was read last time stays on the air
        before.errors = r.errors;
      }
    } else if (!src.epgs.length) {
      guides.delete(src.id);
    }
  }

  // Forget sources whose file is gone (or switched off)
  const live = new Set(sources.map((s) => s.id));
  for (const id of Object.keys(db.data.iptv)) {
    if (!live.has(id)) {
      delete db.data.iptv[id];
      guides.delete(id);
      lastErrors.delete(id);
    }
  }
  return report;
}

/** Channel objects for everything in db.data.iptv, ready for reconcileChannels(). */
function channelsFromCache(db) {
  const out = [];
  for (const [sourceId, src] of Object.entries((db && db.data && db.data.iptv) || {})) {
    for (const c of src.channels || []) {
      if (!Array.isArray(c.streams) || !c.streams.length) continue;
      const id = `ch-iptv-${sourceId}-${slugify(c.key.replace(/^(id|name):/, '')) || c.channelNumber}`;
      out.push({
        id,
        isLive: true,
        isIptv: true,
        iptvSource: sourceId,
        iptvKey: c.key,
        iptvProfile: c.profile || '',
        tvgId: c.tvgId || '',
        decade: null,
        category: c.group || 'IPTV',
        channelNumber: c.channelNumber,
        name: c.name,
        description: '',
        enabled: true,
        settings: { shuffle: false, includeCommercials: false },
        streamUrls: c.streams,
        logoUrl: c.logo || '',
        thumbnailUrl: c.logo || '',
        liveOnline: true,
        // One placeholder entry so every "has content" check that looks at
        // cachedVideos keeps working for live channels.
        cachedVideos: [{ id: `iptv:${id}`, title: c.name, description: '', duration: 0, thumbnailUrl: c.logo || '', isLive: true, isDead: false, lastVerified: Date.now() }],
        lastVideoSync: src.fetchedAt || null,
      });
    }
  }
  return out;
}

/** Guide entries for one IPTV channel, or [] when its source has no guide. */
function programmesFor(channel, fromMs, toMs) {
  if (!channel || !channel.isIptv || !channel.iptvKey) return [];
  const guide = guides.get(channel.iptvSource);
  const list = guide && guide.programmes.get(channel.iptvKey);
  if (!list) return [];
  return list.filter((p) => p.stop > fromMs && p.start < toMs);
}

/** What is on an IPTV channel right now, or null when its guide doesn't say. */
function onNow(channel, atMs = Date.now()) {
  return programmesFor(channel, atMs, atMs + 1)[0] || null;
}

// ---------------------------------------------------------------------------
// Adding sources from the dashboard (routes/iptvRoute.js)
// ---------------------------------------------------------------------------

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  throw err;
}

// What the dashboard may point a source at: an http(s) address, or a file
// that is already in the plugins folder, by name only (no folders, so the
// API can't be used to read around the disk). Files written by hand are not
// held to this, they are the server owner's own.
function checkLocation(value, label, extensions) {
  const s = String(value).trim();
  if (s.length > 2048) fail(`${label} is too long`);
  if (isHttp(s)) {
    let url;
    try {
      url = new URL(s);
    } catch {
      fail(`${label} is not a valid address`);
    }
    if (url.username || url.password) fail(`${label} can't have user:password@ in front of the host. Use the address the way your provider gives it.`);
    return s;
  }
  if (/^[\w][\w .()-]*$/.test(s) && extensions.test(s)) return s;
  return fail(`${label} must be an http(s) address, or the name of a file in the plugins folder`);
}

function wholeNumber(value, label, min, max) {
  const n = typeof value === 'number' ? value : parseInt(String(value).trim(), 10);
  if (!Number.isInteger(n) || n < min || n > max) fail(`${label} must be a whole number from ${min} to ${max}`);
  return n;
}

/**
 * Check a source config (typed into the form, or pasted as JSON) and return
 * a clean copy with only the keys a source file has. Throws err.status = 400.
 */
function normalizeConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Expected a JSON object like { "name": "My TV", "iptv": "https://…/playlist.m3u" }');
  const playlist = input.iptv ?? input.m3u;
  if (typeof playlist !== 'string' || !playlist.trim()) fail('The playlist address is missing ("iptv")');

  const out = {};
  const iptv = checkLocation(playlist, 'The playlist', /\.(m3u8?|txt)$/i);
  let name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : '';
  if (!name) name = isHttp(iptv) ? new URL(iptv).hostname.replace(/^www\./, '') : iptv.replace(/\.[^.]+$/, '');
  if (!slugify(name)) fail('The name needs at least one letter or number');
  out.name = name;
  out.iptv = iptv;
  // One guide, or a list of them (the first that has a channel wins)
  if (input.epg !== undefined && input.epg !== null && typeof input.epg !== 'string' && !Array.isArray(input.epg)) fail('"epg" must be a guide address, or a list of them');
  const epgs = [...new Set((Array.isArray(input.epg) ? input.epg : [input.epg]).filter((v) => typeof v === 'string' && v.trim()).map((v) => checkLocation(v, 'The guide', /\.(xml|gz|xmltv)$/i)))];
  if (epgs.length > MAX_GUIDES) fail(`A source can have at most ${MAX_GUIDES} guides`);
  if (epgs.length) out.epg = epgs.length === 1 ? epgs[0] : epgs;

  const has = (v) => v !== undefined && v !== null && v !== '';
  const start = has(input.channelNumberStart) ? input.channelNumberStart : input.channelNumber;
  if (has(start)) out.channelNumberStart = wholeNumber(start, 'The first channel number', 1, 99999);
  if (has(input.numberOffset)) out.numberOffset = wholeNumber(input.numberOffset, 'The number offset', -99999, 99999);
  if (input.keepNumbers === true) out.keepNumbers = true;
  if (typeof input.group === 'string' && input.group.trim()) out.group = input.group.trim().slice(0, 60);

  if (has(input.include)) {
    if (!Array.isArray(input.include)) fail('"include" must be a list of channel names or tvg-ids');
    const include = [...new Set(input.include.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim().slice(0, 200)))];
    if (include.length > MAX_INCLUDE) fail(`"include" can list at most ${MAX_INCLUDE} channels`);
    if (include.length) out.include = include;
  }
  // Guide channels picked by hand: { "<channel key>": "<guide channel id>" } ("" = no guide)
  if (has(input.epgMap)) {
    if (typeof input.epgMap !== 'object' || Array.isArray(input.epgMap)) fail('"epgMap" must be an object like { "name:my-channel": "GuideId.us" }');
    const map = {};
    for (const [k, v] of Object.entries(input.epgMap)) {
      if (typeof v !== 'string' || !/^(id|name):.{1,240}$/.test(k) || v.length > 300 || /[\r\n\0]/.test(k + v)) fail('"epgMap" has an entry that is not a channel key and a guide channel id');
      map[k] = v.trim();
    }
    if (Object.keys(map).length > MAX_MAP) fail(`"epgMap" can hold at most ${MAX_MAP} channels`);
    if (Object.keys(map).length) out.epgMap = map;
  }
  // Stream profiles: one for the source, and per channel where it differs
  if (has(input.profile)) {
    if (!profiles.isId(input.profile)) fail('"profile" must be the id of a stream profile');
    if (input.profile !== profiles.DEFAULT_ID) out.profile = input.profile;
  }
  if (has(input.profiles)) {
    if (typeof input.profiles !== 'object' || Array.isArray(input.profiles)) fail('"profiles" must be an object like { "name:my-channel": "transcode" }');
    const per = {};
    for (const [k, v] of Object.entries(input.profiles)) {
      if (!/^(id|name):.{1,240}$/.test(k) || !profiles.isId(v)) fail('"profiles" has an entry that is not a channel key and a profile id');
      per[k] = v;
    }
    if (Object.keys(per).length > MAX_MAP) fail(`"profiles" can hold at most ${MAX_MAP} channels`);
    if (Object.keys(per).length) out.profiles = per;
  }
  // Names: text taken out of every channel's name, and names set by hand
  if (has(input.removeFromNames)) {
    const list = typeof input.removeFromNames === 'string' ? input.removeFromNames.split(',') : input.removeFromNames;
    if (!Array.isArray(list)) fail('"removeFromNames" must be a list of words, like ["USA", "HD"]');
    const words = [...new Set(list.filter((v) => typeof v === 'string').map((v) => v.trim()).filter(Boolean))];
    if (words.length > MAX_REMOVE) fail(`"removeFromNames" can hold at most ${MAX_REMOVE} words`);
    if (words.some((w) => w.length > 40 || /[\r\n\0]/.test(w))) fail('A word to take out of the names is too long');
    if (words.length) out.removeFromNames = words;
  }
  if (has(input.names)) {
    if (typeof input.names !== 'object' || Array.isArray(input.names)) fail('"names" must be an object like { "name:my-channel": "My Channel" }');
    const names = {};
    for (const [k, v] of Object.entries(input.names)) {
      if (typeof v !== 'string' || !/^(id|name):.{1,240}$/.test(k) || /[\r\n\0]/.test(k + v)) fail('"names" has an entry that is not a channel key and a name');
      if (v.trim()) names[k] = v.trim().slice(0, MAX_NAME);
    }
    if (Object.keys(names).length > MAX_MAP) fail(`"names" can hold at most ${MAX_MAP} channels`);
    if (Object.keys(names).length) out.names = names;
  }
  if (input.enabled === false) out.enabled = false;
  return out;
}

const locate = (value, dir) => (isHttp(value) ? value : path.join(dir, value));

/**
 * Read a playlist (and its guide) without saving anything, so the dashboard
 * can show what is in it before channels are added.
 */
async function preview(input, opts = {}) {
  const read = opts.readLocation || readLocation;
  const dir = opts.dir || config.pluginsDir;
  const cfg = normalizeConfig(input);

  let text;
  try {
    text = decodeGuide(await read(locate(cfg.iptv, dir), MAX_PLAYLIST_BYTES));
  } catch (err) {
    fail(`Could not read the playlist: ${err.code === 'ENOENT' ? 'no such file in the plugins folder' : err.message}`, 502);
  }
  const all = groupChannels(parseM3u(text));
  if (!all.length) fail('No channels found there. Is it an M3U playlist?', 422);

  let guide = null;
  let matched = new Map();
  const epgs = cfg.epg ? [].concat(cfg.epg) : [];
  if (epgs.length) {
    // Only the guides' channel lists are read here, not their programmes
    const r = await readGuides(epgs.map((e) => locate(e, dir)), all, cfg.epgMap || {}, opts, { channelsOnly: true });
    matched = r.matched;
    guide = r.read
      ? { ok: true, channels: matched.size, guideChannels: r.guideChannels.length, ...(r.errors.length ? { error: r.errors.join('; ') } : {}) }
      : { ok: false, channels: 0, error: r.errors.join('; ') };
  }
  const suggested = cfg.epg ? [] : playlistGuideUrls(text);

  const groups = new Map();
  for (const c of all) groups.set(c.group || '', (groups.get(c.group || '') || 0) + 1);

  return {
    config: cfg,
    total: all.length,
    truncated: all.length > PREVIEW_MAX,
    maxChannels: MAX_CHANNELS,
    suggestedEpg: suggested[0] || '',
    suggestedEpgs: suggested,
    guide,
    groups: [...groups.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    channels: all.slice(0, PREVIEW_MAX).map((c) => ({
      key: c.key,
      name: displayName({ names: cfg.names, removeFromNames: cfg.removeFromNames }, c.key, c.name),
      ...(displayName({ names: cfg.names, removeFromNames: cfg.removeFromNames }, c.key, c.name) !== c.name ? { sourceName: c.name } : {}),
      tvgId: c.tvgId || '',
      logo: /^https?:\/\//i.test(c.logo) ? c.logo : '',
      group: c.group || '',
      chno: c.chno,
      streams: c.streams.length,
      hasGuide: matched.has(c.key),
      guideHow: matched.has(c.key) ? matched.get(c.key).how : '',
    })),
  };
}

/**
 * Write a source file. With `id` it replaces that source (keeping its file
 * and so its channel numbers); without, it makes a new one named after it.
 * @returns {{id: string, file: string, config: object}}
 */
function saveSource(input, opts = {}) {
  const dir = opts.dir || config.pluginsDir;
  const cfg = normalizeConfig(input);
  let file;
  let id;
  if (opts.id) {
    const existing = loadSources(dir).find((s) => s.id === opts.id);
    if (!existing) fail('That IPTV source no longer exists', 404);
    ({ file, id } = existing);
  } else {
    id = slugify(cfg.name);
    file = `${id}.json`;
    const taken = fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith('.json') && slugify(f.replace(/\.json$/i, '')) === id);
    if (taken) fail(`There is already a source or plugin called "${cfg.name}". Edit that one, or pick another name.`, 409);
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), JSON.stringify(cfg, null, 2) + '\n');
  return { id, file, config: cfg };
}

/** Remove a source file. Its channels go at the next refresh. */
function deleteSource(id, opts = {}) {
  const dir = opts.dir || config.pluginsDir;
  const existing = loadSources(dir).find((s) => s.id === id);
  if (!existing) return false;
  fs.unlinkSync(path.join(dir, existing.file));
  return true;
}

const CONFIG_KEYS = ['name', 'iptv', 'epg', 'channelNumberStart', 'numberOffset', 'keepNumbers', 'group', 'include', 'epgMap', 'profile', 'profiles', 'removeFromNames', 'names', 'enabled'];

/** Every source with how its last read went, for the dashboard. */
function listSources(db, opts = {}) {
  const cache = (db && db.data && db.data.iptv) || {};
  return loadSources(opts.dir || config.pluginsDir).map((s) => {
    const cached = cache[s.id];
    const guide = guides.get(s.id);
    const cfg = { name: s.name, iptv: s.raw.iptv || s.raw.m3u };
    for (const key of CONFIG_KEYS.slice(2)) if (s.raw[key] !== undefined) cfg[key] = s.raw[key];
    if (cfg.channelNumberStart === undefined && s.start !== undefined) cfg.channelNumberStart = s.start;
    return {
      id: s.id,
      name: s.name,
      enabled: s.enabled,
      config: cfg,
      channels: cached ? cached.channels.length : 0,
      chosen: s.include.length,
      firstNumber: cached && cached.channels.length ? Math.min(...cached.channels.map((c) => c.channelNumber)) : null,
      lastNumber: cached && cached.channels.length ? Math.max(...cached.channels.map((c) => c.channelNumber)) : null,
      fetchedAt: cached ? cached.fetchedAt : null,
      hasGuide: s.epgs.length > 0,
      guideChannels: guide ? guide.programmes.size : 0,
      guideError: guide && guide.errors.length ? guide.errors.join('; ') : null,
      profile: s.profile || profiles.DEFAULT_ID,
      error: lastErrors.get(s.id) || null,
    };
  });
}

/**
 * One source's channels with the guide channel and profile each has, for the
 * dashboard's channel list. null when there is no such source.
 */
function sourceChannels(db, id, opts = {}) {
  const src = loadSources(opts.dir || config.pluginsDir).find((s) => s.id === id);
  if (!src) return null;
  const cached = ((db && db.data && db.data.iptv) || {})[id];
  const guide = guides.get(id);
  return {
    id,
    name: src.name,
    hasGuide: src.epgs.length > 0,
    guideChannels: guide ? guide.channels.length : 0,
    guideError: guide && guide.errors.length ? guide.errors.join('; ') : null,
    profile: src.profile || profiles.DEFAULT_ID,
    channels: ((cached && cached.channels) || []).map((c) => {
      const m = guide && guide.matched.get(c.key);
      const list = guide && guide.programmes.get(c.key);
      return {
        key: c.key,
        name: c.name,
        // The playlist's own name, when the source's rules or a name set by hand changed it
        ...(c.sourceName ? { sourceName: c.sourceName } : {}),
        renamed: Object.prototype.hasOwnProperty.call(src.names, c.key) ? src.names[c.key] : undefined,
        tvgId: c.tvgId || '',
        channelNumber: c.channelNumber,
        logo: c.logo || '',
        group: c.group || '',
        guide: m ? { id: m.id, name: m.name, how: m.how, programmes: list ? list.length : 0 } : null,
        // undefined: found automatically. "": switched off by hand. Anything else: picked by hand.
        mapped: Object.prototype.hasOwnProperty.call(src.epgMap, c.key) ? src.epgMap[c.key] : undefined,
        profile: src.profiles[c.key] || '',
      };
    }),
  };
}

/**
 * Look for a guide channel by name or id, for picking one by hand.
 * Every word typed has to be in it; the closest names come first.
 */
function searchGuide(id, query, limit = 50) {
  const guide = guides.get(id);
  if (!guide) return [];
  const words = fold(query).split(/[^a-z0-9+.]+/).filter(Boolean);
  const want = normName(query);
  const hits = [];
  for (const g of guide.channels) {
    const hay = `${g.name} ${g.id}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    const norm = normName(g.name);
    const score = !words.length ? 3 : norm === want ? 0 : norm.startsWith(want) ? 1 : 2;
    hits.push({ id: g.id, name: g.name, score, len: g.name.length });
  }
  hits.sort((a, b) => a.score - b.score || a.len - b.len || a.name.localeCompare(b.name));
  return hits.slice(0, Math.max(1, Math.min(200, limit))).map(({ id: gid, name }) => ({ id: gid, name }));
}

/** A first channel number for the next source: the next free thousand. */
function nextStart(db) {
  let highest = 0;
  for (const src of Object.values((db && db.data && db.data.iptv) || {})) {
    for (const n of Object.values(src.numbers || {})) if (Number.isFinite(n) && n > highest) highest = n;
  }
  for (const s of loadSources()) if (Number.isFinite(s.start) && s.start > highest) highest = s.start;
  return Math.max(1000, (Math.floor(highest / 1000) + 1) * 1000);
}

module.exports = {
  loadSources,
  isIptvConfig,
  refresh,
  channelsFromCache,
  programmesFor,
  onNow,
  sourceChannels,
  searchGuide,
  normalizeConfig,
  cleanName,
  preview,
  saveSource,
  deleteSource,
  listSources,
  nextStart,
  MAX_CHANNELS,
  _guides: guides,
};
