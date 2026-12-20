'use strict';

// Plugin loader: reads JSON configs from the plugins/ directory and produces
// channel objects that merge alongside the standard DECADES × CATEGORIES grid.
//
// Each *.json file in plugins/ defines one custom channel.
// See plugins/README or the plan for the schema.

const fs = require('fs');
const path = require('path');
const appConfig = require('../config');
const contentFilter = require('../content/contentFilter');
const { breakFilesFromConfig } = require('../streaming/breaks');

// Installed plugin configs (PLUGINS_DIR env, default <repo>/plugins).
const PLUGINS_DIR = appConfig.pluginsDir;
const REPO_ROOT = path.resolve(__dirname, '../../..');

// A plugin's yamlFile may be a bare name or a repo-relative path. Look in the
// plugins dir itself first (where the installer writes it), then the bundled
// plugin-repo/, then the repo root.
function resolveYamlPath(yamlFile) {
  const name = path.basename(yamlFile);
  const candidates = [
    path.join(PLUGINS_DIR, name),
    path.join(appConfig.pluginRepoDir, name),
    path.resolve(REPO_ROOT, yamlFile),
    path.resolve(PLUGINS_DIR, yamlFile),
  ];
  return candidates.find((c) => fs.existsSync(c)) || candidates[0];
}

/**
 * Parse a YAML file (same format as import-yaml.js). A source is a YouTube
 * playlist / channel / video, or an archive.org item, collection or search.
 * Returns array of { showName, url }.
 */
// A YouTube "show" page (youtube.com/show/VL<playlist id>) is a playlist under
// another address. Read it as the playlist, which is what gets synced.
function playlistUrl(url) {
  const show = String(url).match(/youtube\.com\/show\/VL([A-Za-z0-9_-]+)/);
  return show ? `https://www.youtube.com/playlist?list=${show[1]}` : url;
}

function parseYamlFile(filePath) {
  if (!fs.existsSync(filePath)) return [];

  const content = fs.readFileSync(filePath, 'utf8');
  const entries = [];

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    // '#' lines are comments (disabled sources, notes), never sources
    if (!trimmed || trimmed.startsWith('#') || !/https?:\/\//.test(trimmed)) continue;

    const urlMatch = trimmed.match(/https?:\/\/[^\s]+/);
    if (!urlMatch) continue;

    const beforeUrl = trimmed.slice(0, trimmed.indexOf(urlMatch[0])).replace(/\s*-\s*$/, '').trim();
    const url = playlistUrl(urlMatch[0]);
    // Strip leading year: "1991 - Doug" → "Doug"
    const showName = beforeUrl.replace(/^\d{4}s?\s*-\s*/, '').trim() || 'Untitled';

    entries.push({ showName, url });
  }

  return entries;
}

// What kind of channel a plugin is, for the content filter. Without it a
// plugin is treated as episodic "Shows" and anything under 15 minutes is cut,
// which empties a channel of music videos or commercials.
//   "category": "Music Videos"   (any name from contentFilter's profiles)
// A few loose spellings and "tags" are accepted too.
const CATEGORY_ALIASES = {
  music: 'Music Videos', 'music video': 'Music Videos', musicvideos: 'Music Videos', mtv: 'Music Videos',
  commercial: 'Commercials', ads: 'Commercials', adverts: 'Commercials',
  bumper: 'Bumpers', promos: 'Bumpers', idents: 'Bumpers',
  themes: 'Theme Songs', 'theme song': 'Theme Songs', intros: 'Theme Songs',
  trailer: 'Trailers', cartoon: 'Cartoons', animation: 'Cartoons', anime: 'Cartoons',
  movie: 'Movies', films: 'Movies', sitcom: 'Sitcoms', comedy: 'Sitcoms',
  documentaries: 'Documentary', talk: 'Talk TV', 'late night': 'Talk TV', special: 'Specials', show: 'Shows',
};

function resolveCategory(config, file) {
  const known = Object.keys(contentFilter.CATEGORY_PROFILES);
  const norm = (v) => String(v).toLowerCase().replace(/[-_]+/g, ' ').trim();
  const lookup = (v) => known.find((k) => norm(k) === norm(v)) || CATEGORY_ALIASES[norm(v)] || null;
  if (typeof config.category === 'string' && config.category.trim()) {
    const hit = lookup(config.category);
    if (hit) return hit;
    console.warn(`[Plugin] ${file}: unknown "category" "${config.category}". Use one of: ${known.join(', ')}`);
  }
  for (const tag of Array.isArray(config.tags) ? config.tags : []) {
    const hit = lookup(tag);
    if (hit) return hit;
  }
  return null;
}

function extractLiveVideoId(url) {
  const m =
    String(url).match(/\/live\/([A-Za-z0-9_-]{11})/) ||
    String(url).match(/[?&]v=([A-Za-z0-9_-]{11})/) ||
    String(url).match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

function slugify(str) {
  return str.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/**
 * Load all plugin configs from plugins/*.json.
 * Returns an array of channel objects ready to merge into db.data.channels.
 */
function loadPlugins() {
  if (!fs.existsSync(PLUGINS_DIR)) return [];

  // Sorted: which of two plugins on the same number wins must not depend on the disk
  const files = fs.readdirSync(PLUGINS_DIR).filter((f) => f.endsWith('.json')).sort();
  const channels = [];
  const usedNumbers = new Set();

  for (const file of files) {
    const filePath = path.join(PLUGINS_DIR, file);
    let config;

    try {
      config = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (err) {
      console.warn(`[Plugin] Skipping ${file}: invalid JSON — ${err.message}`);
      continue;
    }

    // An IPTV source ("iptv": "<m3u>") is many channels, not one: it is
    // read by iptv/iptvSources.js.
    if (config && typeof (config.iptv || config.m3u) === 'string') continue;

    // Validate required fields
    if (!config.name || typeof config.name !== 'string') {
      console.warn(`[Plugin] Skipping ${file}: missing "name"`);
      continue;
    }
    if (!config.channelNumber || typeof config.channelNumber !== 'number') {
      console.warn(`[Plugin] Skipping ${file}: missing or invalid "channelNumber"`);
      continue;
    }
    if (config.channelNumber < 95) {
      console.warn(`[Plugin] Skipping ${file}: channelNumber must be 95+ (got ${config.channelNumber}). Channels 1-94 are reserved.`);
      continue;
    }
    if (usedNumbers.has(config.channelNumber)) {
      console.warn(`[Plugin] Skipping ${file}: duplicate channelNumber ${config.channelNumber}`);
      continue;
    }
    // Live plugin: { "name", "channelNumber", "live": "https://www.youtube.com/live/<id>" }
    // — a 24/7 YouTube stream as a channel, no playlist needed.
    if (typeof config.live === 'string' && config.live.trim()) {
      const liveId = extractLiveVideoId(config.live);
      if (!liveId) {
        console.warn(`[Plugin] Skipping ${file}: "live" is not a YouTube live/watch URL`);
        continue;
      }
      usedNumbers.add(config.channelNumber);
      const slug = slugify(config.name);
      channels.push({
        id: `ch-live-${slug}`,
        liveSlug: slug,
        isLive: true,
        isPlugin: true,
        channelNumber: config.channelNumber,
        name: config.name,
        description: config.description || '',
        decade: null,
        category: config.category || 'Live',
        enabled: config.enabled !== false,
        settings: { shuffle: false, includeCommercials: false },
        liveVideoId: liveId,
        liveUrl: `https://www.youtube.com/live/${liveId}`,
        liveYoutubeChannel: config.youtubeChannel || '',
        liveOnline: true,
        thumbnailUrl: config.thumbnailUrl || '',
        pluginConfig: { configFile: file, videoSources: [], live: config.live },
        cachedVideos: [{ id: liveId, title: config.name, description: '', duration: 0, thumbnailUrl: '', isLive: true, isDead: false, lastVerified: Date.now() }],
        lastVideoSync: new Date().toISOString(),
      });
      console.log(`[Plugin] Loaded live channel "${config.name}" (CH ${config.channelNumber}) — ${liveId}`);
      continue;
    }

    if (!config.yamlFile || typeof config.yamlFile !== 'string') {
      console.warn(`[Plugin] Skipping ${file}: missing "yamlFile" (or "live" for a live channel)`);
      continue;
    }

    usedNumbers.add(config.channelNumber);

    // Parse the referenced YAML file
    const yamlPath = resolveYamlPath(config.yamlFile);
    const videoSources = parseYamlFile(yamlPath);
    if (!fs.existsSync(yamlPath)) {
      console.warn(`[Plugin] "${config.name}": YAML file ${config.yamlFile} not found (looked in ${PLUGINS_DIR} and ${REPO_ROOT})`);
    }

    // Commercials / bumpers from lists (streaming/breaks.js)
    const breakFiles = breakFilesFromConfig(config);
    const breakSources = {
      commercials: breakFiles.commercials.flatMap((f) => parseYamlFile(resolveYamlPath(f))),
      bumpers: breakFiles.bumpers.flatMap((f) => parseYamlFile(resolveYamlPath(f))),
    };
    for (const f of [...breakFiles.commercials, ...breakFiles.bumpers]) {
      if (!fs.existsSync(resolveYamlPath(f))) console.warn(`[Plugin] "${config.name}": break list ${f} not found in ${PLUGINS_DIR}`);
    }
    const hasBreakLists = breakSources.commercials.length + breakSources.bumpers.length > 0;

    const id = `ch-plugin-${slugify(config.name)}`;

    channels.push({
      id,
      channelNumber: config.channelNumber,
      name: config.name,
      decade: null,
      category: null,
      enabled: config.enabled !== false,
      isPlugin: true,
      settings: {
        shuffle: config.settings?.shuffle !== false,
        // Naming break lists switches breaks on, unless the file says otherwise
        includeCommercials: hasBreakLists ? config.settings?.includeCommercials !== false : config.settings?.includeCommercials || false,
      },
      pluginConfig: {
        yamlFile: config.yamlFile,
        configFile: file,
        videoSources,
        // Optional: content-filter profile ("Cartoons", "Commercials"…)
        category: resolveCategory(config, file),
        ...(hasBreakLists ? { breakSources, breaksEnabled: config.settings?.includeCommercials !== false } : {}),
      },
      cachedVideos: [],
      lastVideoSync: null,
    });

    console.log(`[Plugin] Loaded "${config.name}" (CH ${config.channelNumber}) — ${videoSources.length} sources from ${config.yamlFile}`);
  }

  return channels;
}

/**
 * Get the list of current plugin channel IDs from disk.
 */
function getPluginIds() {
  return loadPlugins().map((ch) => ch.id);
}

module.exports = { loadPlugins, getPluginIds, parseYamlFile, resolveYamlPath, PLUGINS_DIR };