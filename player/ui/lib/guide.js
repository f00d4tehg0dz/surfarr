// The thinking behind the player window, kept apart from the page so it can
// be tested without one: reading a tuner's lineup and guide, working out
// what is on now and next, and moving between channels.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SurfGuide = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const unescapeXml = (s) => String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');

  // "20261220203000 +0000" → Unix ms. NaN when it is not a guide time.
  function parseTime(text) {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*(?:([+-])(\d{2})(\d{2}))?/.exec(String(text || '').trim());
    if (!m) return NaN;
    const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    const offset = m[7] ? (m[7] === '-' ? -1 : 1) * (+m[8] * 60 + +m[9]) * 60000 : 0;
    return utc - offset;
  }

  // A tuner's lineup.json → channels in number order, each with the path its
  // stream is at. The address in the file is the tuner's own; only the path
  // is kept, and the player reaches it through the relay.
  function parseLineup(lineup, relayUrl) {
    const out = [];
    for (const entry of Array.isArray(lineup) ? lineup : []) {
      if (!entry || typeof entry.URL !== 'string') continue;
      const number = String(entry.GuideNumber == null ? '' : entry.GuideNumber).trim();
      const m = /^https?:\/\/[^/?#]+(\/[^#]*)?/i.exec(entry.URL.trim());
      if (!number || !m || !m[1] || m[1] === '/') continue;
      // SurfArr's own streams can keep their clock running across the joins
      // between videos, which a player reading the stream itself needs
      // (SurfArr 2.1.19). A real HDHomeRun's /auto/ streams are left alone.
      const path = /^\/stream\/[^?]+$/.test(m[1]) ? `${m[1]}?timeline=continuous` : m[1];
      out.push({ number, name: String(entry.GuideName || `Channel ${number}`).trim().slice(0, 80), path: m[1], url: `${relayUrl}${path}` });
    }
    const n = (c) => { const v = parseFloat(c.number); return Number.isFinite(v) ? v : Infinity; };
    return out.sort((a, b) => n(a) - n(b) || a.number.localeCompare(b.number));
  }

  // XMLTV text → { channels: Map id → [names], programmes: Map id → [{ start, stop, title, desc }] }
  function parseXmltv(xml) {
    const channels = new Map();
    const programmes = new Map();
    const text = String(xml || '');
    for (const m of text.matchAll(/<channel\b[^>]*\bid="([^"]*)"[^>]*>([\s\S]*?)<\/channel>/g)) {
      const names = [...m[2].matchAll(/<display-name\b[^>]*>([\s\S]*?)<\/display-name>/g)].map((d) => unescapeXml(d[1]).trim()).filter(Boolean);
      channels.set(unescapeXml(m[1]), names);
    }
    for (const m of text.matchAll(/<programme\b([^>]*)>([\s\S]*?)<\/programme>/g)) {
      const attr = (name) => (new RegExp(`\\b${name}="([^"]*)"`).exec(m[1]) || [])[1];
      const start = parseTime(attr('start'));
      const stop = parseTime(attr('stop'));
      const id = attr('channel');
      if (!id || !Number.isFinite(start) || !Number.isFinite(stop) || stop <= start) continue;
      const tag = (name) => { const t = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(m[2]); return t ? unescapeXml(t[1]).trim() : ''; };
      const key = unescapeXml(id);
      if (!programmes.has(key)) programmes.set(key, []);
      programmes.get(key).push({ start, stop, title: tag('title') || 'No information', desc: tag('desc') });
    }
    for (const list of programmes.values()) list.sort((a, b) => a.start - b.start);
    return { channels, programmes };
  }

  // Which guide entry belongs to which channel of the lineup: by the guide's
  // channel id ("ch12" or "12" for channel 12), or by a display name that is
  // the channel's number or its name.
  function matchGuide(lineup, guide) {
    const byNumber = new Map();
    if (!guide) return byNumber;
    const norm = (s) => String(s).trim().toLowerCase();
    for (const ch of lineup) {
      let found = null;
      for (const [id, names] of guide.channels) {
        const lowered = names.map(norm);
        if (norm(id) === `ch${norm(ch.number)}` || norm(id) === norm(ch.number) || lowered.includes(norm(ch.number)) || lowered.includes(norm(ch.name))) {
          found = id;
          break;
        }
      }
      if (!found && guide.programmes.has(`ch${ch.number}`)) found = `ch${ch.number}`;
      if (found && guide.programmes.has(found)) byNumber.set(ch.number, guide.programmes.get(found));
    }
    return byNumber;
  }

  // What is on at `time`, what follows, and how far through it is (0 to 1)
  function nowNext(programmes, time) {
    const list = programmes || [];
    const i = list.findIndex((p) => p.start <= time && time < p.stop);
    if (i === -1) return { now: null, next: list.find((p) => p.start > time) || null, progress: 0 };
    const now = list[i];
    return { now, next: list[i + 1] || null, progress: Math.min(1, Math.max(0, (time - now.start) / (now.stop - now.start))) };
  }

  // Channel up / down, going round at the ends
  function step(count, index, delta) {
    if (!count) return -1;
    return (((index + delta) % count) + count) % count;
  }

  // The channel someone means by the digits they typed: that exact number,
  // else the first one that starts with them. -1: no such channel.
  function findByNumber(lineup, typed) {
    const want = String(typed).trim();
    if (!want) return -1;
    const exact = lineup.findIndex((c) => c.number === want);
    return exact !== -1 ? exact : lineup.findIndex((c) => c.number.startsWith(want));
  }

  function clock(time, locale) {
    return new Date(time).toLocaleTimeString(locale || undefined, { hour: 'numeric', minute: '2-digit' });
  }

  return { parseTime, parseLineup, parseXmltv, matchGuide, nowNext, step, findByNumber, clock, unescapeXml };
});
