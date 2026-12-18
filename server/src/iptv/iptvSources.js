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
//     "epg": "https://example.com/italy.xml.gz",   // optional XMLTV guide
//     "channelNumberStart": 1000,                  // where its numbers begin
//     "numberOffset": 1000,                        // optional: tvg-chno + offset
//     "keepNumbers": false,                        // optional: use tvg-chno as is
//     "group": "Italia",                           // optional: override group-title
//     "include": ["rai1.it", "Rai 2"]              // optional: only these channels
//   }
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
const { parseM3u, groupChannels, assignNumbers, playlistGuideUrl, slugify } = require('./m3u');
const { extractProgrammes, decodeGuide, channelIds } = require('./xmltv');

const MAX_CHANNELS = parseInt(process.env.IPTV_MAX_CHANNELS, 10) || 500;
const MAX_PLAYLIST_BYTES = (parseInt(process.env.IPTV_MAX_PLAYLIST_MB, 10) || 20) * 1024 * 1024;
const MAX_GUIDE_BYTES = (parseInt(process.env.IPTV_EPG_MAX_MB, 10) || 60) * 1024 * 1024;
const GUIDE_HOURS = 48;
const PREVIEW_MAX = 5000; // most channels sent to the dashboard for picking
const MAX_INCLUDE = 5000;
const USER_AGENT = 'SurfArr (+https://github.com/f00d4tehg0dz/surfarr)';

// Guide data lives in memory only: it is large, short-lived and re-read on
// every refresh.  sourceId → Map<tvg-id, programme[]>
const guides = new Map();
// Why a source's last read failed (for the dashboard).  sourceId → message
const lastErrors = new Map();

const isHttp = (s) => /^https?:\/\//i.test(String(s || ''));
const lower = (s) => String(s || '').trim().toLowerCase();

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
    sources.push({
      id,
      file,
      raw: cfg,
      name: typeof cfg.name === 'string' && cfg.name.trim() ? cfg.name.trim() : id,
      playlist: isHttp(playlist) ? playlist.trim() : path.resolve(dir, playlist),
      epg: typeof cfg.epg === 'string' && cfg.epg.trim() ? (isHttp(cfg.epg) ? cfg.epg.trim() : path.resolve(dir, cfg.epg)) : null,
      start: num(cfg.channelNumberStart) ?? num(cfg.channelNumber),
      offset: num(cfg.numberOffset),
      keep: cfg.keepNumbers === true,
      group: typeof cfg.group === 'string' ? cfg.group.trim() : '',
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
          logo: /^https?:\/\//i.test(c.logo) ? c.logo : '',
          group: src.group || c.group || src.name,
          channelNumber: assigned.get(c.key),
          streams: c.streams,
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

    if (src.epg) {
      try {
        const ids = new Set(((db.data.iptv[src.id] || prev).channels || []).map((c) => (c.tvgId || '').toLowerCase()).filter(Boolean));
        if (ids.size) {
          const xml = decodeGuide(await read(src.epg, MAX_GUIDE_BYTES));
          const now = Date.now();
          const found = extractProgrammes(xml, ids, now - 3600000, now + GUIDE_HOURS * 3600000);
          guides.set(src.id, found);
          console.log(`[IPTV] ${src.name}: guide for ${found.size}/${ids.size} channels`);
        }
      } catch (err) {
        console.warn(`[IPTV] ${src.name}: could not read the guide (${err.message})`);
      }
    } else {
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
  if (!channel || !channel.isIptv || !channel.tvgId) return [];
  const guide = guides.get(channel.iptvSource);
  const list = guide && guide.get(channel.tvgId.toLowerCase());
  if (!list) return [];
  return list.filter((p) => p.stop > fromMs && p.start < toMs);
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
  if (typeof input.epg === 'string' && input.epg.trim()) out.epg = checkLocation(input.epg, 'The guide', /\.(xml|gz|xmltv)$/i);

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
  let guideIds = null;
  if (cfg.epg) {
    try {
      guideIds = channelIds(decodeGuide(await read(locate(cfg.epg, dir), MAX_GUIDE_BYTES)));
      guide = { ok: true, channels: all.filter((c) => c.tvgId && guideIds.has(lower(c.tvgId))).length };
    } catch (err) {
      guide = { ok: false, channels: 0, error: err.code === 'ENOENT' ? 'no such file in the plugins folder' : err.message };
    }
  }

  const groups = new Map();
  for (const c of all) groups.set(c.group || '', (groups.get(c.group || '') || 0) + 1);

  return {
    config: cfg,
    total: all.length,
    truncated: all.length > PREVIEW_MAX,
    maxChannels: MAX_CHANNELS,
    suggestedEpg: cfg.epg ? '' : playlistGuideUrl(text),
    guide,
    groups: [...groups.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    channels: all.slice(0, PREVIEW_MAX).map((c) => ({
      key: c.key,
      name: c.name,
      tvgId: c.tvgId || '',
      logo: /^https?:\/\//i.test(c.logo) ? c.logo : '',
      group: c.group || '',
      chno: c.chno,
      streams: c.streams.length,
      hasGuide: !!(guideIds && c.tvgId && guideIds.has(lower(c.tvgId))),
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

const CONFIG_KEYS = ['name', 'iptv', 'epg', 'channelNumberStart', 'numberOffset', 'keepNumbers', 'group', 'include', 'enabled'];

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
      hasGuide: !!s.epg,
      guideChannels: guide ? guide.size : 0,
      error: lastErrors.get(s.id) || null,
    };
  });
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
  normalizeConfig,
  preview,
  saveSource,
  deleteSource,
  listSources,
  nextStart,
  MAX_CHANNELS,
  _guides: guides,
};
