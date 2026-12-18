'use strict';

// M3U / M3U8 playlist parsing for IPTV sources.
//
//   #EXTM3U
//   #EXTINF:-1 tvg-id="rai1.it" tvg-name="Rai 1" tvg-logo="https://…/rai1.png" tvg-chno="1" group-title="Italia",Rai 1
//   #EXTVLCOPT:http-user-agent=Mozilla/5.0
//   https://example.com/rai1/index.m3u8
//
// Several entries for the same channel (same tvg-id, or the same name when
// there is no id) become ONE channel with several stream URLs: the first is
// the primary, the rest are failovers.

// Only network streams. A playlist fetched from the internet must never be
// able to point FFmpeg at a local file ("file:///etc/passwd", "concat:…").
const DEFAULT_PROTOCOLS = ['http:', 'https:'];

// Never, whatever IPTV_ALLOW_PROTOCOLS says: these read from this machine
const LOCAL_PROTOCOLS = new Set(['file', 'concat', 'concatf', 'pipe', 'fd', 'subfile', 'cache', 'data', 'crypto', 'async']);

/** Extra protocol names from IPTV_ALLOW_PROTOCOLS ("rtmp, udp") without the colon. */
function extraProtocols() {
  return String(process.env.IPTV_ALLOW_PROTOCOLS || '')
    .split(/[\s,]+/)
    .map((p) => p.trim().toLowerCase().replace(/:$/, ''))
    .filter((p) => /^[a-z][a-z0-9+.-]*$/.test(p) && !LOCAL_PROTOCOLS.has(p));
}

function allowedProtocols() {
  return [...DEFAULT_PROTOCOLS, ...extraProtocols().map((p) => `${p}:`)];
}

function isAllowedStreamUrl(url) {
  try {
    return allowedProtocols().includes(new URL(String(url).trim()).protocol);
  } catch {
    return false;
  }
}

// key="value" pairs from an #EXTINF line (values may contain commas)
function parseAttributes(text) {
  const attrs = {};
  const re = /([A-Za-z0-9_-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(text))) attrs[m[1].toLowerCase()] = m[2].trim();
  return attrs;
}

// The display name is what follows the last comma that is outside quotes
function displayName(line) {
  let inQuotes = false;
  let cut = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuotes = !inQuotes;
    else if (c === ',' && !inQuotes) cut = i;
  }
  return cut === -1 ? '' : line.slice(cut + 1).trim();
}

/**
 * @param {string} text — playlist body
 * @returns {Array<{name, tvgId, logo, chno, group, url, headers}>} in file order
 */
function parseM3u(text) {
  const entries = [];
  let pending = null;
  for (const raw of String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;

    if (/^#EXTINF:/i.test(line)) {
      const attrs = parseAttributes(line);
      const chno = parseInt(attrs['tvg-chno'] || attrs['channel-number'] || '', 10);
      pending = {
        name: displayName(line) || attrs['tvg-name'] || '',
        tvgId: attrs['tvg-id'] || '',
        logo: attrs['tvg-logo'] || '',
        chno: Number.isFinite(chno) ? chno : null,
        group: attrs['group-title'] || '',
        headers: {},
      };
      continue;
    }
    if (/^#EXTGRP:/i.test(line)) {
      if (pending && !pending.group) pending.group = line.slice(8).trim();
      continue;
    }
    if (/^#EXTVLCOPT:/i.test(line)) {
      if (!pending) continue;
      const opt = line.slice(11);
      const eq = opt.indexOf('=');
      if (eq === -1) continue;
      const key = opt.slice(0, eq).trim().toLowerCase();
      const value = opt.slice(eq + 1).trim();
      if (key === 'http-user-agent') pending.headers['User-Agent'] = value;
      else if (key === 'http-referrer' || key === 'http-referer') pending.headers.Referer = value;
      else if (key === 'http-origin') pending.headers.Origin = value;
      continue;
    }
    if (line.startsWith('#')) continue;

    // A URL line closes the pending entry. No #EXTINF before it = bare list.
    const entry = pending || { name: '', tvgId: '', logo: '', chno: null, group: '', headers: {} };
    pending = null;
    if (!isAllowedStreamUrl(line)) continue;
    entry.url = line;
    if (!entry.name) entry.name = entry.tvgId || line.split('/').filter(Boolean).pop() || 'Channel';
    entries.push(entry);
  }
  return entries;
}

// Many playlists name their guide in the first line:
//   #EXTM3U x-tvg-url="https://example.com/guide.xml.gz"
function playlistGuideUrl(text) {
  const first = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] || '';
  if (!/^#EXTM3U/i.test(first)) return '';
  const attrs = parseAttributes(first);
  const url = String(attrs['x-tvg-url'] || attrs['url-tvg'] || attrs['tvg-url'] || '').split(',')[0].trim();
  return /^https?:\/\//i.test(url) ? url : '';
}

function slugify(str) {
  return String(str).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Entries → channels, merging duplicates into failover lists.
 * @returns {Array<{key, name, tvgId, logo, chno, group, streams: [{url, headers}]}>}
 */
function groupChannels(entries) {
  const byKey = new Map();
  for (const e of entries || []) {
    const key = e.tvgId ? `id:${e.tvgId.toLowerCase()}` : `name:${slugify(e.name)}`;
    let ch = byKey.get(key);
    if (!ch) {
      ch = { key, name: e.name, tvgId: e.tvgId, logo: e.logo, chno: e.chno, group: e.group, streams: [] };
      byKey.set(key, ch);
    }
    if (!ch.logo && e.logo) ch.logo = e.logo;
    if (ch.chno === null && e.chno !== null) ch.chno = e.chno;
    if (!ch.group && e.group) ch.group = e.group;
    if (!ch.streams.some((s) => s.url === e.url)) ch.streams.push({ url: e.url, headers: e.headers || {} });
  }
  return [...byKey.values()];
}

/**
 * Channel numbers that stay put from one sync to the next.
 *
 * @param {object[]} channels — groupChannels() output, in playlist order
 * @param {object} opts
 *   numbers:    { [key]: number } remembered from earlier syncs (mutated)
 *   start:      first number for channels that need one (default 1000)
 *   offset:     when set, a channel's own tvg-chno + offset is used
 *   keep:       use tvg-chno as it is (same as offset 0)
 * @returns {Map<string, number>} key → channel number
 */
function assignNumbers(channels, opts = {}) {
  const numbers = opts.numbers || {};
  const start = Number.isFinite(opts.start) ? opts.start : 1000;
  const useOwn = opts.keep || Number.isFinite(opts.offset);
  const offset = Number.isFinite(opts.offset) ? opts.offset : 0;

  const out = new Map();
  const taken = new Set();
  // Numbers remembered for channels that are missing today stay reserved, so
  // nobody is moved off a number when one of them comes back.
  const reserved = new Set(Object.values(numbers).filter(Number.isFinite));

  // 1. Channels we have seen before keep their number, whatever happens
  for (const ch of channels) {
    const n = numbers[ch.key];
    if (Number.isFinite(n) && !taken.has(n)) {
      out.set(ch.key, n);
      taken.add(n);
    }
  }
  // 2. New channels: their own number (plus offset) when asked for and free
  if (useOwn) {
    for (const ch of channels) {
      if (out.has(ch.key) || ch.chno === null) continue;
      const n = ch.chno + offset;
      if (n > 0 && !taken.has(n) && !reserved.has(n)) {
        out.set(ch.key, n);
        taken.add(n);
      }
    }
  }
  // 3. Everything else: the next free number from `start`
  let next = start;
  for (const ch of channels) {
    if (out.has(ch.key)) continue;
    while (taken.has(next) || reserved.has(next)) next++;
    out.set(ch.key, next);
    taken.add(next);
  }
  for (const [key, n] of out) numbers[key] = n;

  // A channel that is missing today keeps its number for when it is back.
  // But a playlist that renames its channels all the time must not push the
  // numbers up for ever: once far more are remembered than exist, let go of
  // the ones that are not in the playlist.
  const remembered = Object.keys(numbers);
  if (remembered.length > channels.length * 4 + 1000) {
    for (const key of remembered) if (!out.has(key)) delete numbers[key];
  }
  return out;
}

module.exports = { parseM3u, groupChannels, assignNumbers, isAllowedStreamUrl, extraProtocols, playlistGuideUrl, slugify };
