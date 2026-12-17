'use strict';

// IPTV sources: M3U playlists whose channels sit in the lineup next to the
// scheduled ones.
//
// A source is a small JSON file in the plugins folder:
//
//   plugins/italy.json
//   {
//     "name": "Italian TV",
//     "iptv": "https://example.com/italy.m3u",     // URL, or a file in plugins/
//     "epg": "https://example.com/italy.xml.gz",   // optional XMLTV guide
//     "channelNumberStart": 1000,                  // where its numbers begin
//     "numberOffset": 1000,                        // optional: tvg-chno + offset
//     "keepNumbers": false,                        // optional: use tvg-chno as is
//     "group": "Italia"                            // optional: override group-title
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
const { parseM3u, groupChannels, assignNumbers, slugify } = require('./m3u');
const { extractProgrammes, decodeGuide } = require('./xmltv');

const MAX_CHANNELS = parseInt(process.env.IPTV_MAX_CHANNELS, 10) || 500;
const MAX_PLAYLIST_BYTES = (parseInt(process.env.IPTV_MAX_PLAYLIST_MB, 10) || 20) * 1024 * 1024;
const MAX_GUIDE_BYTES = (parseInt(process.env.IPTV_EPG_MAX_MB, 10) || 60) * 1024 * 1024;
const GUIDE_HOURS = 48;
const USER_AGENT = 'SurfArr (+https://github.com/f00d4tehg0dz/surfarr)';

// Guide data lives in memory only: it is large, short-lived and re-read on
// every refresh.  sourceId → Map<tvg-id, programme[]>
const guides = new Map();

const isHttp = (s) => /^https?:\/\//i.test(String(s || ''));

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
    sources.push({
      id,
      file,
      name: typeof cfg.name === 'string' && cfg.name.trim() ? cfg.name.trim() : id,
      playlist: isHttp(playlist) ? playlist.trim() : path.resolve(dir, playlist),
      epg: typeof cfg.epg === 'string' && cfg.epg.trim() ? (isHttp(cfg.epg) ? cfg.epg.trim() : path.resolve(dir, cfg.epg)) : null,
      start: num(cfg.channelNumberStart) ?? num(cfg.channelNumber),
      offset: num(cfg.numberOffset),
      keep: cfg.keepNumbers === true,
      group: typeof cfg.group === 'string' ? cfg.group.trim() : '',
      enabled: cfg.enabled !== false,
    });
  }
  return sources;
}

/** Is this plugin JSON an IPTV source (so the plugin loader leaves it alone)? */
function isIptvConfig(cfg) {
  return !!cfg && typeof (cfg.iptv || cfg.m3u) === 'string';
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
 * Read every source again and store the result in db.data.iptv.
 * Never throws: a source that fails keeps what it had.
 * @returns {Promise<Array<{id, ok, channels, error?}>>}
 */
async function refresh(db, opts = {}) {
  const read = opts.readLocation || readLocation;
  const sources = (opts.sources || loadSources()).filter((s) => s.enabled);
  db.data.iptv = db.data.iptv && typeof db.data.iptv === 'object' ? db.data.iptv : {};
  const report = [];

  for (const src of sources) {
    const prev = db.data.iptv[src.id] || { numbers: {}, channels: [] };
    try {
      const text = (await read(src.playlist, MAX_PLAYLIST_BYTES)).toString('utf8');
      let channels = groupChannels(parseM3u(text));
      if (!channels.length) throw new Error('no playable channels in the playlist');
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
      report.push({ id: src.id, ok: true, channels: channels.length });
      console.log(`[IPTV] ${src.name}: ${channels.length} channels`);
    } catch (err) {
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
    }
  }

  // Forget sources whose file is gone (or switched off)
  const live = new Set(sources.map((s) => s.id));
  for (const id of Object.keys(db.data.iptv)) {
    if (!live.has(id)) {
      delete db.data.iptv[id];
      guides.delete(id);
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

module.exports = { loadSources, isIptvConfig, refresh, channelsFromCache, programmesFor, _guides: guides };
