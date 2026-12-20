'use strict';

// Channels made in the dashboard ("My channels"). Underneath, each one is an
// ordinary plugin: a <base>.json config and a <base>.yaml list in the plugins
// folder, marked "custom": true so the dashboard knows it may edit them. They
// load, sync and play exactly like a plugin written by hand.

const fs = require('fs');
const path = require('path');
const archive = require('../content/archive');
const { CATEGORY_PROFILES } = require('../content/contentFilter');

const MAX_SOURCES = 200;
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
  if (body.sources.length > MAX_SOURCES) return { ok: false, error: `A channel can have up to ${MAX_SOURCES} links` };
  const sources = [];
  const seen = new Set();
  for (let i = 0; i < body.sources.length; i++) {
    const s = body.sources[i];
    const rawUrl = typeof s === 'string' ? s : s && s.url;
    const read = typeof rawUrl === 'string' ? readSource(rawUrl) : null;
    if (!read) {
      return { ok: false, error: `Link ${i + 1} is not a YouTube playlist or video, or an archive.org item, collection or search: ${plainText(String(rawUrl || '')).slice(0, 80)}` };
    }
    if (seen.has(read.url)) continue;
    seen.add(read.url);
    sources.push({ name: sourceName(typeof s === 'object' ? s.name : ''), url: read.url, kind: read.kind });
  }

  return { ok: true, channel: { name, channelNumber, category, shuffle: body.shuffle !== false, sources } };
}

// The two files a channel is kept in
function toFiles(channel, base) {
  const fileBase = base || `${FILE_PREFIX}${slugify(channel.name)}`;
  const config = {
    name: channel.name,
    channelNumber: channel.channelNumber,
    yamlFile: `${fileBase}.yaml`,
    ...(channel.category ? { category: channel.category } : {}),
    custom: true,
    settings: { shuffle: channel.shuffle !== false },
  };
  const yaml = [
    `# ${channel.name}: made in the SurfArr dashboard (My channels).`,
    '# One source per line: Name - address',
    ...channel.sources.map((s) => `${s.name || channel.name} - ${s.url}`),
    '',
  ].join('\n');
  return { base: fileBase, json: `${JSON.stringify(config, null, 2)}\n`, yaml };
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
    const yamlPath = path.join(pluginsDir, config.yamlFile);
    const sources = [];
    if (fs.existsSync(yamlPath)) {
      for (const raw of fs.readFileSync(yamlPath, 'utf8').split('\n')) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const url = (line.match(/https?:\/\/\S+/) || [])[0];
        if (!url) continue;
        const read = readSource(url);
        sources.push({ name: line.slice(0, line.indexOf(url)).replace(/\s*-\s*$/, '').trim(), url: read ? read.url : url, kind: read ? read.kind : 'other' });
      }
    }
    out.push({
      id: base,
      name: String(config.name || base),
      channelNumber: config.channelNumber,
      category: typeof config.category === 'string' ? config.category : null,
      shuffle: config.settings?.shuffle !== false,
      sources,
    });
  }
  return out;
}

function save(pluginsDir, channel, base) {
  const files = toFiles(channel, base);
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.writeFileSync(path.join(pluginsDir, `${files.base}.yaml`), files.yaml, 'utf8');
  fs.writeFileSync(path.join(pluginsDir, `${files.base}.json`), files.json, 'utf8');
  return files.base;
}

// Removes a dashboard-made channel's two files. false: there is no such channel.
function remove(pluginsDir, base) {
  if (!validBase(base) || !list(pluginsDir).some((c) => c.id === base)) return false;
  const rootDir = path.resolve(pluginsDir);
  for (const ext of ['.json', '.yaml']) {
    const targetPath = path.resolve(rootDir, `${base}${ext}`);
    const rel = path.relative(rootDir, targetPath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
    try { fs.unlinkSync(targetPath); } catch { /* already gone */ }
  }
  return true;
}

// The lowest free number at or above 300, clear of the store's packs
function nextNumber(taken) {
  const used = new Set(taken);
  for (let n = 300; n <= MAX_NUMBER; n++) if (!used.has(n)) return n;
  return null;
}

module.exports = {
  readSource, validate, toFiles, list, save, remove, nextNumber, slugify,
  categories: () => Object.keys(CATEGORY_PROFILES),
  MAX_SOURCES, MAX_NAME, MIN_NUMBER, MAX_NUMBER, FILE_PREFIX,
};
