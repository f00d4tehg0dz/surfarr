'use strict';

// M3U / M3U8 playlist parsing for IPTV sources.
//
//   #EXTM3U
//   #EXTINF:-1 tvg-id="rai1.it" tvg-name="Rai 1" tvg-logo="https://…/rai1.png" tvg-chno="1" group-title="Italia",Rai 1
//   #EXTVLCOPT:http-user-agent=Mozilla/5.0
//   https://example.com/rai1/index.m3u8
//
// Playlists come in a few dialects, and all of these are read: attributes in
// "double" quotes, 'single' quotes or none; #EXTGRP; request headers given as
// #EXTVLCOPT lines, an #EXTHTTP:{json} line, #KODIPROP stream_headers, a
// user-agent="…" attribute, or tacked onto the address after a "|"; and bare
// lists of addresses with no #EXTINF at all. Xtream Codes providers work
// through their playlist address (…/get.php?username=…&type=m3u_plus).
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

// key="value" pairs from an #EXTINF line (values may contain commas).
// Also key='value', and key=value up to the next space or comma.
function parseAttributes(text) {
  const attrs = {};
  const re = /([A-Za-z0-9_-]+)=(?:"([^"]*)"|'([^']*)'|([^\s,"']+))/g;
  let m;
  while ((m = re.exec(text))) attrs[m[1].toLowerCase()] = (m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4]).trim();
  return attrs;
}

const HEADER_NAMES = { 'user-agent': 'User-Agent', referer: 'Referer', referrer: 'Referer', origin: 'Origin', cookie: 'Cookie', authorization: 'Authorization' };

// One request header from a playlist. Only names that make sense for a
// stream request, and nothing that could break out of the header line.
function setHeader(headers, name, value) {
  const key = HEADER_NAMES[String(name || '').trim().toLowerCase()];
  const v = String(value === undefined || value === null ? '' : value).replace(/[\r\n]/g, ' ').trim();
  if (key && v && v.length <= 2000) headers[key] = v;
}

// "User-Agent=Foo&Referer=https://x/" (after a "|" on the address, or in #KODIPROP)
function readHeaderPairs(headers, text) {
  for (const part of String(text || '').split('&')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    let value = part.slice(eq + 1);
    try { value = decodeURIComponent(value); } catch {}
    setHeader(headers, part.slice(0, eq), value);
  }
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
        tvgId: attrs['tvg-id'] || attrs['channel-id'] || '',
        tvgName: attrs['tvg-name'] || '',
        logo: attrs['tvg-logo'] || attrs.logo || '',
        chno: Number.isFinite(chno) ? chno : null,
        group: attrs['group-title'] || '',
        headers: {},
      };
      setHeader(pending.headers, 'user-agent', attrs['user-agent'] || attrs['http-user-agent']);
      setHeader(pending.headers, 'referer', attrs['http-referrer'] || attrs['http-referer'] || attrs.referer);
      continue;
    }
    if (/^#EXTHTTP:/i.test(line)) {
      if (!pending) continue;
      try {
        const obj = JSON.parse(line.slice(9));
        if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) if (typeof v === 'string') setHeader(pending.headers, k, v);
      } catch {}
      continue;
    }
    if (/^#KODIPROP:/i.test(line)) {
      if (!pending) continue;
      const m = line.match(/^#KODIPROP:\s*inputstream\.adaptive\.(?:stream|manifest)_headers\s*=\s*(.*)$/i);
      if (m) readHeaderPairs(pending.headers, m[1]);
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
      if (key === 'http-user-agent') setHeader(pending.headers, 'user-agent', value);
      else if (key === 'http-referrer' || key === 'http-referer') setHeader(pending.headers, 'referer', value);
      else if (key === 'http-origin') setHeader(pending.headers, 'origin', value);
      else if (key === 'http-cookie') setHeader(pending.headers, 'cookie', value);
      continue;
    }
    if (line.startsWith('#')) continue;

    // A URL line closes the pending entry. No #EXTINF before it = bare list.
    const entry = pending || { name: '', tvgId: '', tvgName: '', logo: '', chno: null, group: '', headers: {} };
    pending = null;
    // Kodi style: "https://host/stream.m3u8|User-Agent=Foo&Referer=https://host/"
    let url = line;
    const bar = line.indexOf('|');
    if (bar > 0 && /^[A-Za-z-]+=/.test(line.slice(bar + 1))) {
      url = line.slice(0, bar).trim();
      readHeaderPairs(entry.headers, line.slice(bar + 1));
    }
    if (!isAllowedStreamUrl(url)) continue;
    entry.url = url;
    if (!entry.name) entry.name = entry.tvgId || url.split('?')[0].split('/').filter(Boolean).pop() || 'Channel';
    entries.push(entry);
  }
  return entries;
}

// Many playlists name their guide in the first line:
//   #EXTM3U x-tvg-url="https://example.com/guide.xml.gz"
function playlistGuideUrl(text) {
  return playlistGuideUrls(text)[0] || '';
}

// …sometimes several, with commas between them
function playlistGuideUrls(text) {
  const first = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] || '';
  if (!/^#EXTM3U/i.test(first)) return [];
  const attrs = parseAttributes(first);
  return String(attrs['x-tvg-url'] || attrs['url-tvg'] || attrs['tvg-url'] || '')
    .split(',')
    .map((u) => u.trim())
    .filter((u) => /^https?:\/\//i.test(u))
    .slice(0, 5);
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
      ch = { key, name: e.name, tvgId: e.tvgId, tvgName: e.tvgName || '', logo: e.logo, chno: e.chno, group: e.group, streams: [] };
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

module.exports = { parseM3u, groupChannels, assignNumbers, isAllowedStreamUrl, extraProtocols, playlistGuideUrl, playlistGuideUrls, slugify };
