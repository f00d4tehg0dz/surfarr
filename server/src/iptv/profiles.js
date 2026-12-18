'use strict';

// Stream profiles: how an IPTV channel is fetched and handed on.
//
// Providers differ. One wants a certain User-Agent, another sends interlaced
// MPEG-2 that only looks right converted, a third is plain MPEG-TS that needs
// no FFmpeg at all. A profile is a named set of those choices. A source has
// a default profile and any channel can have its own (Settings → IPTV).
//
// Three come built in:
//   ffmpeg     pass the stream through untouched, convert only when it won't play
//   proxy      hand the provider's MPEG-TS straight on, no FFmpeg (lightest)
//   transcode  always convert to H.264 + AAC
// Your own are kept in db.json (db.data.iptvProfiles).
//
// A profile is settings, never FFmpeg flags typed in by hand: a free-form flag
// could point FFmpeg at files on this machine, which is exactly what the
// playlist rules keep out.

const { slugify } = require('./m3u');

const MODES = ['ffmpeg', 'proxy', 'transcode'];
const RESOLUTIONS = ['', 'source', '480p', '720p', '1080p'];
const ANALYZE = ['', 'fast', 'long'];
const MAX_PROFILES = 50;

const BUILT_IN = [
  { id: 'ffmpeg', name: 'FFmpeg', builtIn: true, mode: 'ffmpeg', description: "Passes the stream through as it is and converts only when a player can't take it. The default." },
  { id: 'proxy', name: 'Proxy', builtIn: true, mode: 'proxy', description: "Hands the provider's MPEG-TS straight to Plex, Jellyfin or Emby without FFmpeg. Lightest on the server. HLS addresses and the dashboard player still go through FFmpeg." },
  { id: 'transcode', name: 'Transcode', builtIn: true, mode: 'transcode', description: 'Always converts to H.264 + AAC. For streams that stutter, are interlaced, or use a codec your player refuses.' },
];
const DEFAULT_ID = 'ffmpeg';

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  throw err;
}

const isId = (v) => typeof v === 'string' && /^[a-z0-9-]{1,40}$/.test(v);

function custom(db) {
  const list = db && db.data && Array.isArray(db.data.iptvProfiles) ? db.data.iptvProfiles : [];
  return list.filter((p) => p && isId(p.id) && !BUILT_IN.some((b) => b.id === p.id));
}

/** Every profile, the built-in ones first. */
function list(db) {
  return [...BUILT_IN, ...custom(db).map((p) => ({ ...p, builtIn: false }))];
}

/** The profile with this id, or the default when there is none (any more). */
function get(db, id) {
  return list(db).find((p) => p.id === id) || BUILT_IN[0];
}

const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
// Headers FFmpeg and fetch set themselves; overriding them only breaks things
const OWN_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'range', 'accept-encoding']);

function cleanText(value, label, max) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') fail(`${label} must be text`);
  const v = value.trim();
  if (v.length > max) fail(`${label} is too long`);
  if (/[\r\n\0]/.test(v)) fail(`${label} can't contain line breaks`);
  return v;
}

function cleanNumber(value, label, min, max) {
  if (value === undefined || value === null || value === '') return 0;
  const n = typeof value === 'number' ? value : parseInt(String(value).trim(), 10);
  if (!Number.isInteger(n) || n < min || n > max) fail(`${label} must be a whole number from ${min} to ${max}`);
  return n;
}

/** Check a profile from the dashboard and return a clean copy. Throws err.status = 400. */
function normalize(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Expected a profile like { "name": "My provider", "mode": "ffmpeg" }');
  const name = cleanText(input.name, 'The name', 60);
  if (!name || !slugify(name)) fail('The profile needs a name with at least one letter or number');
  const mode = input.mode === undefined || input.mode === '' ? 'ffmpeg' : input.mode;
  if (!MODES.includes(mode)) fail(`"mode" must be one of: ${MODES.join(', ')}`);

  const out = { name, mode };
  const userAgent = cleanText(input.userAgent, 'The User-Agent', 400);
  if (userAgent) out.userAgent = userAgent;
  const referer = cleanText(input.referer, 'The Referer', 1000);
  if (referer) out.referer = referer;

  if (input.headers !== undefined && input.headers !== null && input.headers !== '') {
    if (typeof input.headers !== 'object' || Array.isArray(input.headers)) fail('"headers" must be an object like { "Origin": "https://example.com" }');
    const headers = {};
    for (const [k, v] of Object.entries(input.headers)) {
      const key = String(k).trim();
      if (!key && !v) continue;
      if (!HEADER_NAME.test(key)) fail(`"${key}" is not a valid header name`);
      if (OWN_HEADERS.has(key.toLowerCase())) fail(`The "${key}" header can't be set from a profile`);
      const value = cleanText(v, `The "${key}" header`, 2000);
      if (value) headers[key] = value;
    }
    if (Object.keys(headers).length > 10) fail('A profile can set at most 10 headers');
    if (Object.keys(headers).length) out.headers = headers;
  }

  const resolution = input.resolution === undefined || input.resolution === null ? '' : input.resolution;
  if (!RESOLUTIONS.includes(resolution)) fail(`"resolution" must be one of: source, 480p, 720p, 1080p`);
  if (resolution) out.resolution = resolution;
  const videoBitrate = cleanNumber(input.videoBitrate, 'The video bitrate', 200, 50000);
  if (videoBitrate) out.videoBitrate = videoBitrate;
  const audioBitrate = cleanNumber(input.audioBitrate, 'The audio bitrate', 32, 640);
  if (audioBitrate) out.audioBitrate = audioBitrate;
  if (input.deinterlace === true) out.deinterlace = true;
  if (input.reconnect === false) out.reconnect = false;
  const timeout = cleanNumber(input.timeoutSeconds, 'The timeout', 3, 120);
  if (timeout) out.timeoutSeconds = timeout;
  const analyze = input.analyze === undefined || input.analyze === null ? '' : input.analyze;
  if (!ANALYZE.includes(analyze)) fail('"analyze" must be "fast", "long" or left out');
  if (analyze) out.analyze = analyze;
  return out;
}

/**
 * Add a profile, or replace the one with `id`. Mutates db.data (caller writes).
 * @returns {object} the saved profile
 */
function save(db, input, id) {
  const profile = normalize(input);
  db.data.iptvProfiles = custom(db);
  const all = db.data.iptvProfiles;
  if (id !== undefined && id !== null && id !== '') {
    if (BUILT_IN.some((b) => b.id === id)) fail("The built-in profiles can't be changed. Add your own instead.");
    const at = all.findIndex((p) => p.id === id);
    if (at === -1) fail('That profile no longer exists', 404);
    all[at] = { id, ...profile };
    return all[at];
  }
  const newId = slugify(profile.name).slice(0, 40);
  if (list(db).some((p) => p.id === newId)) fail(`There is already a profile called "${profile.name}". Pick another name.`, 409);
  if (all.length >= MAX_PROFILES) fail(`At most ${MAX_PROFILES} profiles`);
  const saved = { id: newId, ...profile };
  all.push(saved);
  return saved;
}

/** Remove one of your own profiles. Channels using it go back to the default. */
function remove(db, id) {
  if (BUILT_IN.some((b) => b.id === id)) fail("The built-in profiles can't be removed");
  const all = custom(db);
  const next = all.filter((p) => p.id !== id);
  if (next.length === all.length) return false;
  db.data.iptvProfiles = next;
  return true;
}

module.exports = { list, get, save, remove, normalize, isId, BUILT_IN, DEFAULT_ID, MODES };
