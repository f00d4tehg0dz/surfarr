'use strict';

// Commercial breaks from playlists, with bumpers.
//
// Until now a break could only play files from the commercials folder. A
// channel can now name YAML lists (YouTube / archive.org, same format as a
// plugin list) for its commercials and for its bumpers, the short channel
// idents that open and close a break:
//
//   plugins/mtv.json
//   {
//     "name": "MTV", "channelNumber": 611, "yamlFile": "mtv.yaml",
//     "category": "Music Videos",
//     "commercials": ["commercials.yaml"],
//     "bumpers": ["mtv-ident.yaml"]
//   }
//
// A break is then:  bumper → commercials (about COMMERCIAL_BREAK_SECONDS) → bumper
//
// COMMERCIALS_YAML / BUMPERS_YAML (comma separated file names) do the same
// for every channel that has commercial breaks switched on and no lists of
// its own.

const config = require('../config');

const DEFAULT_CLIP_SECONDS = 30; // a clip whose length we don't know
const MAX_CLIPS = 8;
const MAX_BUMPER_SECONDS = 120;

function asList(value) {
  if (!value) return [];
  return (Array.isArray(value) ? value : String(value).split(','))
    .map((v) => String(v || '').trim())
    .filter(Boolean);
}

/**
 * The YAML files a plugin config names for its breaks.
 * Accepts  "commercials": "a.yaml" | ["a.yaml", "b.yaml"]  (same for "bumpers")
 * and      "breaks": [{ "type": "bumpers", "yamlFiles": ["a.yaml"] }, …]
 */
function breakFilesFromConfig(cfg) {
  const out = { commercials: asList(cfg && cfg.commercials), bumpers: asList(cfg && cfg.bumpers) };
  for (const b of Array.isArray(cfg && cfg.breaks) ? cfg.breaks : []) {
    if (!b || b.enabled === false) continue;
    const type = String(b.type || '').toLowerCase();
    const files = asList(b.yamlFiles || b.yamlFile);
    if (type.startsWith('bumper')) out.bumpers.push(...files);
    else if (type.startsWith('commercial')) out.commercials.push(...files);
  }
  out.commercials = [...new Set(out.commercials)];
  out.bumpers = [...new Set(out.bumpers)];
  return out;
}

const usable = (list) => (Array.isArray(list) ? list.filter((v) => v && v.id && !v.isDead) : []);

function pick(list, rand, avoid) {
  if (!list.length) return null;
  const pool = avoid && list.length > 1 ? list.filter((v) => v.id !== avoid.id) : list;
  return pool[Math.floor(rand() * pool.length) % pool.length];
}

/**
 * Decide what one break plays.
 *
 * @param {{commercials?: object[], bumpers?: object[]}} pool — playlist clips ({ id, duration })
 * @param {object} [opts]
 *   rand:          () => 0..1 (default Math.random; breaks are random on purpose)
 *   targetSeconds: how long the commercials should run in total
 *   maxClips:      upper bound on the number of commercials
 *   localFiles:    [{ path }] from the commercials folder, used when no list has commercials
 * @returns {Array<{kind: 'bumper'|'commercial', video: object} | {kind: 'local', path: string}>}
 */
function planBreak(pool, opts = {}) {
  const rand = opts.rand || Math.random;
  const target = Number.isFinite(opts.targetSeconds) ? opts.targetSeconds : config.commercialBreakSeconds || 150;
  const maxClips = opts.maxClips || MAX_CLIPS;
  // A 40 minute "80s commercials compilation" is a programme, not a break
  const maxClipSeconds = Math.max(target * 2, 300);
  const commercials = usable(pool && pool.commercials).filter((v) => !(v.duration > maxClipSeconds));
  const bumpers = usable(pool && pool.bumpers).filter((v) => !(v.duration > MAX_BUMPER_SECONDS));

  const middle = [];
  if (commercials.length && target > 0) {
    // Shuffle a copy, then take clips until the break is long enough
    const deck = commercials.slice();
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    let total = 0;
    for (const clip of deck) {
      if (total >= target || middle.length >= maxClips) break;
      middle.push({ kind: 'commercial', video: clip });
      total += clip.duration > 0 ? clip.duration : DEFAULT_CLIP_SECONDS;
    }
  }
  // No playlist commercials: the files from the commercials folder, if any
  if (!middle.length) {
    for (const file of opts.localFiles || []) {
      if (file && file.path) middle.push({ kind: 'local', path: file.path });
    }
  }

  const plan = [];
  const opener = pick(bumpers, rand);
  if (opener) plan.push({ kind: 'bumper', video: opener });
  plan.push(...middle);
  // Close with a bumper only when it bracketed something
  if (opener && middle.length) plan.push({ kind: 'bumper', video: pick(bumpers, rand, opener) });
  return plan;
}

/** The clips a channel's breaks draw from: its own lists, else the global ones. */
function poolFor(channel, db) {
  const own = channel && channel.breakPool;
  if (own && (usable(own.commercials).length || usable(own.bumpers).length)) return own;
  const global = db && db.data && db.data.breakPool;
  if (global && (usable(global.commercials).length || usable(global.bumpers).length)) return global;
  return null;
}

/** Does this channel play breaks at all? */
function wantsBreaks(channel) {
  // The channel's "Commercial breaks" switch. A plugin that names break lists
  // gets it switched on for it (pluginLoader.js, reconcile.js); after that the
  // dashboard decides.
  return !!channel && !channel.isLive && !!(channel.settings && channel.settings.includeCommercials);
}

/**
 * Expand break lists into clips.
 *
 * @param {{commercials: Array<{showName,url}>, bumpers: Array<{showName,url}>}} sources
 * @param {object} previous — the pool from the last sync (kept where a list fails)
 * @param {object} deps — { list(url, showName) → videos[], filter(videos, category, showName) → videos[] }
 */
async function buildPool(sources, previous, deps) {
  const out = { commercials: [], bumpers: [], syncedAt: new Date().toISOString() };
  for (const kind of ['commercials', 'bumpers']) {
    const category = kind === 'bumpers' ? 'Bumpers' : 'Commercials';
    const seen = new Set();
    let failed = 0;
    for (const src of (sources && sources[kind]) || []) {
      try {
        const listed = await deps.list(src.url, src.showName);
        for (const v of deps.filter(listed, category, src.showName)) {
          if (!v || !v.id || seen.has(v.id)) continue;
          seen.add(v.id);
          out[kind].push({ id: v.id, title: v.title || '', duration: parseInt(v.duration, 10) || 0 });
        }
      } catch (err) {
        failed++;
        console.warn(`[Breaks] could not read ${kind} list ${src.url}: ${err.message}`);
      }
    }
    // A list that failed keeps what it gave us last time
    if (failed && previous && Array.isArray(previous[kind])) {
      for (const v of previous[kind]) {
        if (v && v.id && !seen.has(v.id)) {
          seen.add(v.id);
          out[kind].push(v);
        }
      }
    }
    // Clips found dead while streaming stay dead
    const dead = new Set(((previous && previous[kind]) || []).filter((v) => v && v.isDead).map((v) => v.id));
    for (const v of out[kind]) if (dead.has(v.id)) v.isDead = true;
  }
  return out;
}

module.exports = { planBreak, poolFor, wantsBreaks, buildPool, breakFilesFromConfig, asList };
