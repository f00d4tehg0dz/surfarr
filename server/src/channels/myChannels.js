'use strict';

// Channels made in the dashboard ("My channels"). Underneath, each one is an
// ordinary plugin: a <base>.json config and a <base>.yaml list in the plugins
// folder, marked "custom": true so the dashboard knows it may edit them. They
// load, sync and play exactly like a plugin written by hand.

const fs = require('fs');
const path = require('path');
const archive = require('../content/archive');
const { inside } = require('../pathInside');
const { CATEGORY_PROFILES } = require('../content/contentFilter');

const MAX_SOURCES = 200;
const MAX_BREAK_SOURCES = 50;
const MAX_NAME = 60;
const MIN_NUMBER = 95; // 1-94 belong to the built-in grid
const MAX_NUMBER = 9999;
const FILE_PREFIX = 'my-';

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);
const ARCHIVE_HOSTS = new Set(['archive.org', 'www.archive.org']);
const VIDEO_ID = '[A-Za-z0-9_-]{11}';

const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const plainText = (s) => String(s).replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();

// What a pasted link is, in the form the sync reads best. null: not a link
// SurfArr can make a channel from.
function readSource(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();

  if (ARCHIVE_HOSTS.has(host)) {
    const url = `https://archive.org${u.pathname}${u.search}`;
    if (archive.parseArchiveUrl(url)) return { kind: 'archive', url };
    if (u.pathname.startsWith('/search') && u.searchParams.get('query')) return { kind: 'archive', url };
    return null;
  }
  if (!YOUTUBE_HOSTS.has(host)) return null;

  const show = u.pathname.match(/^\/show\/VL([A-Za-z0-9_-]+)/);
  const list = u.searchParams.get('list') || (show && show[1]);
  if (list && /^[A-Za-z0-9_-]{10,}$/.test(list)) {
    return { kind: 'playlist', url: `https://www.youtube.com/playlist?list=${list}` };
  }
  const id = host === 'youtu.be'
    ? (u.pathname.match(new RegExp(`^/(${VIDEO_ID})$`)) || [])[1]
    : u.searchParams.get('v') || (u.pathname.match(new RegExp(`^/(?:live|shorts|embed)/(${VIDEO_ID})`)) || [])[1];
  if (id && new RegExp(`^${VIDEO_ID}$`).test(id)) return { kind: 'video', url: `https://www.youtube.com/watch?v=${id}` };
  // A channel's page: everything it has uploaded
  const page = u.pathname.match(/^\/(@[A-Za-z0-9._-]{3,30}|channel\/UC[A-Za-z0-9_-]{22}|(?:c|user)\/[A-Za-z0-9._-]{1,60})(?:\/|$)/);
  if (page && host !== 'youtu.be') return { kind: 'channel', url: `https://www.youtube.com/${page[1]}/videos` };
  return null;
}

// A show name that is safe on a "Name - address" line of a list
function sourceName(raw) {
  return plainText(raw || '').replace(/https?:\/\/\S*/gi, '').replace(/^#+\s*/, '').replace(/\s+-\s*$/, '').trim().slice(0, 80);
}

/**
 * Check what the dashboard sent. `others` are the channels already in the
 * lineup that are not this one: [{ channelNumber, name }].
 * Returns { ok: true, channel } or { ok: false, error }.
 */
function validate(body, others = []) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, error: 'Send the channel as a JSON object' };

  if (typeof body.name !== 'string') return { ok: false, error: 'Give the channel a name' };
  const name = plainText(body.name);
  if (!name || name.length > MAX_NAME || /[<>]/.test(name)) {
    return { ok: false, error: `The name must be 1 to ${MAX_NAME} characters of plain text` };
  }
  const slug = slugify(name);
  if (!slug) return { ok: false, error: 'The name needs at least one letter or number' };
  if (others.some((o) => slugify(o.name || '') === slug)) return { ok: false, error: `There is already a channel called "${name}"` };

  const channelNumber = typeof body.channelNumber === 'string' && /^\d+$/.test(body.channelNumber) ? Number(body.channelNumber) : body.channelNumber;
  if (!Number.isInteger(channelNumber) || channelNumber < MIN_NUMBER || channelNumber > MAX_NUMBER) {
    return { ok: false, error: `The channel number must be a whole number from ${MIN_NUMBER} to ${MAX_NUMBER}` };
  }
  const clash = others.find((o) => o.channelNumber === channelNumber);
  if (clash) return { ok: false, error: `Channel ${channelNumber} is already ${clash.name}` };

  let category = null;
  if (body.category !== undefined && body.category !== null && body.category !== '') {
    category = Object.keys(CATEGORY_PROFILES).find((c) => c.toLowerCase() === String(body.category).toLowerCase()) || null;
    if (!category) return { ok: false, error: `Unknown channel type "${plainText(String(body.category)).slice(0, 40)}"` };
  }

  if (!Array.isArray(body.sources) || !body.sources.length) return { ok: false, error: 'Add at least one YouTube or archive.org link' };
  const sources = readLinks(body.sources, 'Link', MAX_SOURCES, 'A channel');
  if (sources.error) return { ok: false, error: sources.error };

  // Commercial breaks (optional): clips to play between episodes
  const breaks = {};
  for (const [key, label] of [['commercials', 'Commercial'], ['bumpers', 'Bumper']]) {
    const given = body[key];
    if (given === undefined || given === null) { breaks[key] = []; continue; }
    if (!Array.isArray(given)) return { ok: false, error: `Send the ${key} as a list of links` };
    const read = readLinks(given, `${label} link`, MAX_BREAK_SOURCES, `The ${key} list`);
    if (read.error) return { ok: false, error: read.error };
    breaks[key] = read.list;
  }

  return { ok: true, channel: { name, channelNumber, category, shuffle: body.shuffle !== false, sources: sources.list, ...breaks } };
}

// A list of pasted links, each a string or { name, url }. { list } or { error }.
function readLinks(given, label, max, what) {
  if (given.length > max) return { error: `${what} can have up to ${max} links` };
  const list = [];
  const seen = new Set();
  for (let i = 0; i < given.length; i++) {
    const s = given[i];
    const rawUrl = typeof s === 'string' ? s : s && s.url;
    const read = typeof rawUrl === 'string' ? readSource(rawUrl) : null;
    if (!read) {
      return { error: `${label} ${i + 1} is not a YouTube playlist, video or channel, or an archive.org item, collection or search: ${plainText(String(rawUrl || '')).slice(0, 80)}` };
    }
    if (seen.has(read.url)) continue;
    seen.add(read.url);
    list.push({ name: sourceName(s && typeof s === 'object' ? s.name : ''), url: read.url, kind: read.kind });
  }
  return { list };
}

const listText = (title, fallbackName, sources) => [
  `# ${title}`,
  '# One source per line: Name - address',
  ...sources.map((s) => `${s.name || fallbackName} - ${s.url}`),
  '',
].join('\n');

const BREAK_KINDS = [['commercials', 'Commercials'], ['bumpers', 'Bumpers']];
const breakFile = (base, key) => `${base}-${key}.yaml`;
const asArray = (v) => (Array.isArray(v) ? v : v ? [v] : []).filter((x) => typeof x === 'string');

/**
 * The files a channel is kept in: its config, its list, and a list each for
 * commercials and bumpers when it has them. `previous` is the config already
 * on disk: anything added to it by hand (a "breaks" block, another break
 * list, a description) is kept; only what the form manages is rewritten.
 */
function toFiles(channel, base, previous) {
  const fileBase = base || `${FILE_PREFIX}${slugify(channel.name)}`;
  const kept = previous && typeof previous === 'object' && !Array.isArray(previous) ? { ...previous } : {};
  for (const key of ['name', 'channelNumber', 'yamlFile', 'category', 'custom', 'settings']) delete kept[key];
  const config = {
    name: channel.name,
    channelNumber: channel.channelNumber,
    yamlFile: `${fileBase}.yaml`,
    ...(channel.category ? { category: channel.category } : {}),
    custom: true,
    settings: { ...(previous && typeof previous.settings === 'object' && previous.settings ? previous.settings : {}), shuffle: channel.shuffle !== false },
    ...kept,
  };
  const extra = {};
  const stale = [];
  for (const [key, label] of BREAK_KINDS) {
    const file = breakFile(fileBase, key);
    const others = asArray(kept[key]).filter((f) => f !== file);
    const mine = channel[key] || [];
    if (mine.length) {
      extra[file] = listText(`${label} for ${channel.name}: made in the SurfArr dashboard (My channels).`, label, mine);
      config[key] = [file, ...others];
    } else {
      stale.push(file);
      if (others.length) config[key] = others;
      else delete config[key];
    }
  }
  const yaml = listText(`${channel.name}: made in the SurfArr dashboard (My channels).`, channel.name, channel.sources);
  return { base: fileBase, json: `${JSON.stringify(config, null, 2)}\n`, yaml, extra, stale };
}

// The sources on the lines of one list file
function readListFile(file) {
  const out = [];
  if (!fs.existsSync(file)) return out;
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const url = (line.match(/https?:\/\/\S+/) || [])[0];
    if (!url) continue;
    const read = readSource(url);
    out.push({ name: line.slice(0, line.indexOf(url)).replace(/\s*-\s*$/, '').trim(), url: read ? read.url : url, kind: read ? read.kind : 'other' });
  }
  return out;
}

const validBase = (base) => typeof base === 'string' && /^[a-z0-9][a-z0-9-]{0,80}$/.test(base);

// Every channel in the plugins folder that was made in the dashboard
function list(pluginsDir) {
  if (!fs.existsSync(pluginsDir)) return [];
  const out = [];
  for (const file of fs.readdirSync(pluginsDir).filter((f) => f.endsWith('.json')).sort()) {
    let config;
    try { config = JSON.parse(fs.readFileSync(path.join(pluginsDir, file), 'utf8')); } catch { continue; }
    if (!config || typeof config !== 'object' || config.custom !== true || typeof config.yamlFile !== 'string') continue;
    const base = file.slice(0, -'.json'.length);
    if (!validBase(base) || config.yamlFile !== `${base}.yaml`) continue;
    const sources = readListFile(path.join(pluginsDir, config.yamlFile));
    // A break list's default show name is its own label, which is not a name anyone typed
    const breaks = (key, label) => (asArray(config[key]).includes(breakFile(base, key)) ? readListFile(path.join(pluginsDir, breakFile(base, key))) : [])
      .map((s) => (s.name === label ? { ...s, name: '' } : s));
    out.push({
      id: base,
      name: String(config.name || base),
      channelNumber: config.channelNumber,
      category: typeof config.category === 'string' ? config.category : null,
      shuffle: config.settings?.shuffle !== false,
      sources: sources.map((s) => (s.name === config.name ? { ...s, name: '' } : s)),
      commercials: breaks('commercials', 'Commercials'),
      bumpers: breaks('bumpers', 'Bumpers'),
    });
  }
  return out;
}

function save(pluginsDir, channel, base) {
  let previous = null;
  if (base !== undefined && base !== null && !validBase(base)) throw new Error('Not a channel made in the dashboard');
  if (base) {
    try { previous = JSON.parse(fs.readFileSync(inside(pluginsDir, `${base}.json`), 'utf8')); } catch { /* a new channel */ }
  }
  const files = toFiles(channel, base, previous);
  if (!validBase(files.base)) throw new Error('The channel name does not make a usable file name');
  fs.mkdirSync(pluginsDir, { recursive: true });
  const write = (name, text) => {
    const target = inside(pluginsDir, name);
    if (!target) throw new Error(`Refusing to write outside the plugins folder: ${name}`);
    fs.writeFileSync(target, text, 'utf8');
  };
  write(`${files.base}.yaml`, files.yaml);
  for (const [name, text] of Object.entries(files.extra)) write(name, text);
  for (const name of files.stale) {
    const target = inside(pluginsDir, name);
    if (!target) continue;
    try { fs.unlinkSync(target); } catch { /* there was none */ }
  }
  write(`${files.base}.json`, files.json);
  return files.base;
}

// Removes a dashboard-made channel's two files. false: there is no such channel.
function remove(pluginsDir, base) {
  if (!validBase(base) || !list(pluginsDir).some((c) => c.id === base)) return false;
  for (const name of [`${base}.json`, `${base}.yaml`, ...BREAK_KINDS.map(([key]) => breakFile(base, key))]) {
    const target = inside(pluginsDir, name);
    if (!target) continue;
    try { fs.unlinkSync(target); } catch { /* already gone */ }
  }
  return true;
}

/**
 * Look at what pasted links hold before a channel is made from them: how many
 * videos, and how many of those the channel type would keep.
 * deps: { list(url, showName) → videos, filter(videos, { category, showName }) → { kept, dropped } }
 */
async function checkLinks(links, category, deps, concurrency = 3) {
  const results = new Array(links.length);
  let next = 0;
  async function worker() {
    while (next < links.length) {
      const i = next++;
      const link = links[i];
      const base = { url: link.url, name: link.name || '', kind: link.kind };
      try {
        const videos = await deps.list(link.url, link.name || '');
        const { kept } = deps.filter(videos, { category: category || 'Shows', showName: link.name || '' });
        results[i] = { ...base, ok: true, total: videos.length, kept: kept.length, sample: kept[0]?.title || videos[0]?.title || '' };
      } catch (err) {
        results[i] = { ...base, ok: false, error: plainText(String(err && err.message ? err.message : err)).slice(0, 200) || 'Could not read this link' };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, links.length) }, worker));
  return results;
}

// The lowest free number at or above 300, clear of the store's packs
function nextNumber(taken) {
  const used = new Set(taken);
  for (let n = 300; n <= MAX_NUMBER; n++) if (!used.has(n)) return n;
  return null;
}

module.exports = {
  readSource, validate, toFiles, list, save, remove, nextNumber, slugify, checkLinks, readLinks,
  categories: () => Object.keys(CATEGORY_PROFILES),
  MAX_SOURCES, MAX_BREAK_SOURCES, MAX_CHECK: 30, MAX_NAME, MIN_NUMBER, MAX_NUMBER, FILE_PREFIX,
};
