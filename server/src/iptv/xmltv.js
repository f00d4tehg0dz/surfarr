'use strict';

// Reads an external XMLTV guide and works out which of its channels belong
// to which playlist channels.
//
// These files get big: a national guide is 60 MB gzipped, half a gigabyte
// unpacked, a million programmes. So the guide is never held in memory. It is
// read as a stream (unpacking gzip on the way), one <channel> or <programme>
// at a time, and only the programmes of channels we carry are kept.
//
// What a guide file may be: plain XML or gzip (told by its first bytes, not
// its name), ids in any letter case, "double" or 'single' quoted attributes,
// programmes without a stop time, and a channel list or none at all.

const zlib = require('zlib');
const { Readable } = require('stream');

// "20241225120000 +0100" | "20241225120000" (UTC) | ISO 8601 → Unix ms, or NaN
function parseXmltvDate(value) {
  const s = String(value || '').trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-])?(\d{2})?(\d{2})?/);
  if (!m) return /^\d{4}-\d{2}-\d{2}T/.test(s) ? Date.parse(s) : NaN;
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

const ATTR = {};
function attr(head, name) {
  const re = ATTR[name] || (ATTR[name] = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`));
  const m = head.match(re);
  return m ? (m[1] !== undefined ? m[1] : m[2]) : '';
}

// Guides are usually served gzipped (.xml.gz), sometimes without saying so
function decodeGuide(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const gz = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  return (gz ? zlib.gunzipSync(buf) : buf).toString('utf8');
}

// Buffer | string | stream | async iterable of Buffers → async iterable of Buffers
function chunksOf(input) {
  if (typeof input === 'string') return Readable.from([Buffer.from(input)]);
  if (Buffer.isBuffer(input) || input instanceof Uint8Array) return Readable.from([Buffer.from(input)]);
  return input;
}

const MAX_ELEMENT = 4 * 1024 * 1024; // one <programme> is never this long: the file is broken

/**
 * Walk a guide from start to end without holding it.
 * handlers.onChannel(head, body) / handlers.onProgramme(head, body) get the
 * inside of the opening tag and the element's content. Return false from
 * either to stop reading early.
 * @returns {Promise<{bytes: number, stopped: boolean}>} bytes = unpacked size read
 */
async function scanXmltv(input, handlers = {}) {
  const source = chunksOf(input)[Symbol.asyncIterator]();
  // Enough of the start to tell gzip from plain text, however small the pieces
  let head = Buffer.alloc(0);
  while (head.length < 2) {
    const first = await source.next();
    if (first.done) break;
    head = Buffer.concat([head, Buffer.from(first.value)]);
  }
  if (!head.length) return { bytes: 0, stopped: false };
  const raw = Readable.from((async function* () {
    yield head;
    for (;;) {
      const next = await source.next();
      if (next.done) return;
      yield next.value;
    }
  })(), { objectMode: false });

  let stream = raw;
  if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
    stream = zlib.createGunzip();
    raw.on('error', (err) => stream.destroy(err));
    raw.pipe(stream);
  }

  const decoder = new TextDecoder('utf-8');
  const open = /<(channel|programme)(\s[^>]*?)?(\/?)>/g;
  let text = '';
  let bytes = 0;
  let stopped = false;

  const drain = () => {
    open.lastIndex = 0;
    let keepFrom = -1; // start of an element whose end has not arrived yet
    let done = 0; // everything before this has been dealt with
    let m;
    while ((m = open.exec(text))) {
      let body = '';
      let end = open.lastIndex;
      if (!m[3]) {
        const close = `</${m[1]}>`;
        const at = text.indexOf(close, end);
        if (at === -1) {
          keepFrom = m.index;
          break;
        }
        body = text.slice(end, at);
        end = at + close.length;
        open.lastIndex = end;
      }
      done = end;
      const handler = m[1] === 'channel' ? handlers.onChannel : handlers.onProgramme;
      if (handler && handler(m[2] || '', body) === false) {
        stopped = true;
        return;
      }
    }
    if (keepFrom === -1) {
      // An opening tag may be cut in half at the end of this chunk
      const lt = text.lastIndexOf('<');
      keepFrom = lt >= done && text.indexOf('>', lt) === -1 ? lt : text.length;
    }
    text = text.slice(keepFrom);
    if (text.length > MAX_ELEMENT) text = '';
  };

  try {
    for await (const chunk of stream) {
      bytes += chunk.length;
      text += decoder.decode(chunk, { stream: true });
      drain();
      if (stopped) break;
    }
    if (!stopped) {
      text += decoder.decode();
      drain();
    }
  } finally {
    if (stream !== raw) stream.destroy();
    raw.destroy();
  }
  return { bytes, stopped };
}

// ---------------------------------------------------------------------------
// Which guide channel is which playlist channel
// ---------------------------------------------------------------------------

const fold = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

// "USA  FOX NEWS", "US - Fox News HD", "[US] Fox News FHD" → "foxnews"
function normName(s) {
  let t = String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  // A country tag in front, when it is set apart from the name ("usa network" is a name)
  t = t.replace(/^[[(](?:usa?|uk|gb|ca|can|au|aus|de|fr|it|es|nl|mx|br|in|ie|nz)[\])]\s*[-:|]?\s*/, '')
    .replace(/^(?:usa?|uk|gb|ca|can|au|aus|de|fr|it|es|nl|mx|br|in|ie|nz)(?:\s*[-:|]\s*|\s{2,})/, '');
  t = t.replace(/&/g, ' and ');
  // Picture quality says nothing about what is on
  t = t.replace(/\b(?:uhd|fhd|hd|sd|4k|8k|hevc|h\.?26[45]|1080[pi]?|720p?|480[pi]?|[56]0fps)\b/g, ' ');
  return t.replace(/[^a-z0-9+]+/g, '');
}

// How a match was made, best first
const HOW = ['', 'manual', 'id', 'name', 'similar', 'similar'];

function push(map, key, value) {
  if (!key) return;
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * Read one guide for a set of playlist channels.
 *
 * @param {Buffer|string|AsyncIterable<Buffer>} input
 * @param {object} opts
 *   channels:     [{ key, name, tvgId?, tvgName? }] from the playlist
 *   map:          { [channel key]: guide channel id } set by hand ("" = no guide)
 *   fromMs/toMs:  keep programmes overlapping this window
 *   channelsOnly: stop at the first programme (just say what would match)
 * @returns {Promise<{ matched: Map<key, {id, name, how, rank, programmes: object[]}>, guideChannels: [{id, name}], bytes: number }>}
 */
async function readGuide(input, opts = {}) {
  const map = opts.map || {};
  const manualKeys = new Set(Object.keys(map));
  const byManual = new Map();
  const byId = new Map();
  const byName = new Map();
  const byNorm = new Map();
  for (const key of manualKeys) if (map[key]) push(byManual, fold(map[key]), key);
  for (const c of opts.channels || []) {
    if (manualKeys.has(c.key)) continue; // set by hand: nothing else may claim it
    if (c.tvgId) push(byId, fold(c.tvgId), c.key);
    for (const name of new Set([c.name, c.tvgName].filter(Boolean))) {
      push(byName, fold(name), c.key);
      push(byNorm, normName(name), c.key);
    }
  }

  const fromMs = Number.isFinite(opts.fromMs) ? opts.fromMs : -Infinity;
  const toMs = Number.isFinite(opts.toMs) ? opts.toMs : Infinity;
  const seen = new Map(); // folded guide id → candidate | null
  const guideChannels = [];
  let order = 0;

  // Does this guide channel serve any of ours, and how good is the match?
  function consider(id, names, listed) {
    const idl = fold(id);
    if (!idl) return null;
    if (seen.has(idl)) return seen.get(idl);
    const serves = new Map();
    const add = (keys, rank) => {
      for (const key of keys || []) if (!serves.has(key) || serves.get(key) > rank) serves.set(key, rank);
    };
    add(byManual.get(idl), 1);
    add(byId.get(idl), 2);
    add(byName.get(idl), 3);
    for (const n of names) add(byName.get(fold(n)), 3);
    for (const n of names) add(byNorm.get(normName(n)), 4);
    add(byNorm.get(normName(id)), 4);
    add(byNorm.get(normName(id.replace(/\.[a-z0-9]{1,8}$/i, ''))), 5); // "FoxNews.us"
    const cand = serves.size ? { id, name: names[0] || id, serves, programmes: [], order: order++ } : null;
    seen.set(idl, cand);
    if (listed && guideChannels.length < 60000) guideChannels.push({ id, name: names[0] || id });
    return cand;
  }

  const result = await scanXmltv(input, {
    onChannel(head, body) {
      const id = decodeEntities(attr(head, 'id'));
      if (!id) return undefined;
      const names = [];
      const re = /<display-name(?:\s[^>]*)?>([\s\S]*?)<\/display-name>/g;
      let m;
      while ((m = re.exec(body))) {
        const n = decodeEntities(m[1]);
        if (n) names.push(n);
      }
      consider(id, names, true);
      return undefined;
    },
    onProgramme(head, body) {
      if (opts.channelsOnly && guideChannels.length) return false;
      const id = decodeEntities(attr(head, 'channel'));
      const idl = fold(id);
      if (!idl) return undefined;
      // No <channel> list in this guide: the programmes say which channels there are
      const cand = seen.has(idl) ? seen.get(idl) : consider(id, [], true);
      if (!cand || opts.channelsOnly) return undefined;
      const start = parseXmltvDate(attr(head, 'start'));
      if (!Number.isFinite(start) || start >= toMs) return undefined;
      let stop = parseXmltvDate(attr(head, 'stop'));
      if (!Number.isFinite(stop)) stop = NaN; // worked out from the next programme
      else if (stop <= start || stop <= fromMs) return undefined;
      if (Number.isNaN(stop) && start < fromMs - 12 * 3600000) return undefined;
      if (cand.programmes.length >= 5000) return undefined;
      const title = firstTag(body, 'title');
      if (!title) return undefined;
      const icon = body.match(/<icon\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/);
      cand.programmes.push({ start, stop, title, desc: firstTag(body, 'desc'), icon: icon ? decodeEntities(icon[1] || icon[2]) : '' });
      return undefined;
    },
  });

  const matched = new Map();
  for (const cand of seen.values()) {
    if (!cand) continue;
    cand.programmes.sort((a, b) => a.start - b.start);
    // A programme without a stop time runs until the next one starts
    for (let i = 0; i < cand.programmes.length; i++) {
      const p = cand.programmes[i];
      if (Number.isNaN(p.stop)) p.stop = i + 1 < cand.programmes.length ? cand.programmes[i + 1].start : p.start + 3600000;
    }
    cand.programmes = cand.programmes.filter((p) => p.stop > p.start && p.stop > fromMs && p.start < toMs);
    for (const [key, rank] of cand.serves) {
      const best = matched.get(key);
      const has = cand.programmes.length > 0;
      // A channel with programmes beats one without; then the better kind of match; then the first in the file
      const better = !best
        || (has && !best.programmes.length)
        || (has === best.programmes.length > 0 && (rank < best.rank || (rank === best.rank && cand.order < best.order)));
      if (better) matched.set(key, { id: cand.id, name: cand.name, how: HOW[rank], rank, order: cand.order, programmes: cand.programmes });
    }
  }
  return { matched, guideChannels, bytes: result.bytes };
}

module.exports = { parseXmltvDate, decodeEntities, decodeGuide, scanXmltv, readGuide, normName, fold };
