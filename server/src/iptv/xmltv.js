'use strict';

// Pulls the programmes we need out of an external XMLTV guide.
//
// These files are big (tens of MB) and we want a few channels and the next
// day or two, so this is a scan for <programme> elements, not a DOM parse.

const zlib = require('zlib');

// "20241225120000 +0100" | "20241225120000" (UTC) → Unix ms, or NaN
function parseXmltvDate(value) {
  const m = String(value || '').trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-])?(\d{2})?(\d{2})?/);
  if (!m) return NaN;
  const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  if (!m[7]) return utc;
  const offsetMin = (+(m[8] || 0) * 60 + +(m[9] || 0)) * (m[7] === '-' ? -1 : 1);
  return utc - offsetMin * 60000;
}

function decodeEntities(s) {
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .trim();
}

function firstTag(body, tag) {
  const m = body.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  return m ? decodeEntities(m[1]) : '';
}

const attr = (head, name) => (head.match(new RegExp(`\\b${name}="([^"]*)"`)) || [])[1] || '';

/**
 * @param {string} xml
 * @param {Set<string>|null} wantedIds — lower-cased XMLTV channel ids (null = all)
 * @param {number} fromMs / toMs — keep programmes overlapping this window
 * @returns {Map<string, Array<{start, stop, title, desc, icon}>>} keyed by lower-cased id
 */
function extractProgrammes(xml, wantedIds, fromMs, toMs) {
  const out = new Map();
  const re = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/g;
  let m;
  while ((m = re.exec(xml))) {
    const head = m[1];
    const id = decodeEntities(attr(head, 'channel')).toLowerCase();
    if (!id || (wantedIds && !wantedIds.has(id))) continue;
    const start = parseXmltvDate(attr(head, 'start'));
    const stop = parseXmltvDate(attr(head, 'stop'));
    if (!Number.isFinite(start) || !Number.isFinite(stop) || stop <= start) continue;
    if (stop <= fromMs || start >= toMs) continue;
    const body = m[2];
    const title = firstTag(body, 'title');
    if (!title) continue;
    const icon = (body.match(/<icon\b[^>]*\bsrc="([^"]+)"/) || [])[1] || '';
    if (!out.has(id)) out.set(id, []);
    out.get(id).push({ start, stop, title, desc: firstTag(body, 'desc'), icon: decodeEntities(icon) });
  }
  for (const list of out.values()) list.sort((a, b) => a.start - b.start);
  return out;
}

/** The channel ids a guide has anything for (lower-cased). */
function channelIds(xml) {
  const ids = new Set();
  let m;
  const channel = /<channel\b[^>]*\bid="([^"]*)"/g;
  while ((m = channel.exec(xml))) ids.add(decodeEntities(m[1]).toLowerCase());
  if (ids.size) return ids;
  // No <channel> list: go by the programmes
  const programme = /<programme\b[^>]*\bchannel="([^"]*)"/g;
  while ((m = programme.exec(xml))) ids.add(decodeEntities(m[1]).toLowerCase());
  return ids;
}

// Guides are usually served gzipped (.xml.gz), sometimes without saying so
function decodeGuide(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const gz = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  return (gz ? zlib.gunzipSync(buf) : buf).toString('utf8');
}

module.exports = { parseXmltvDate, extractProgrammes, decodeGuide, decodeEntities, channelIds };
