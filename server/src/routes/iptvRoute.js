'use strict';

// IPTV sources from the dashboard (Settings → IPTV).
//
// GET    /api/iptv/sources       — the sources, and how each one's last read went
// POST   /api/iptv/preview       — read a playlist (and guide) without saving anything
// POST   /api/iptv/sources       — add a source, or replace one ({ id, config })
// DELETE /api/iptv/sources/:id   — remove a source and its channels
// POST   /api/iptv/refresh       — read the playlists again now ({ id } for just one)
// GET    /api/iptv/sources/:id/channels  — a source's channels: guide match and profile of each
// GET    /api/iptv/sources/:id/guide?q=  — look for a guide channel, to pick one by hand
// GET    /api/iptv/profiles      — the stream profiles (built in, and your own)
// POST   /api/iptv/profiles      — add a profile, or replace one ({ id, profile })
// DELETE /api/iptv/profiles/:id  — remove one of your own
//
// All of it is admin-only, the reads too: a playlist address usually carries
// the login for the IPTV provider.

const express = require('express');
const router = express.Router();
const { getDb } = require('../db/lowdb');
const { requireAdmin } = require('../middleware/requireAdmin');
const { pluginWriteLimiter } = require('../middleware/rateLimits');
const iptv = require('../iptv/iptvSources');
const profiles = require('../iptv/profiles');

router.use(requireAdmin);

const validId = (id) => typeof id === 'string' && /^[a-z0-9-]{1,100}$/.test(id);

function sendError(res, err) {
  const status = Number.isInteger(err.status) ? err.status : 500;
  if (status >= 500 && status !== 502) console.error('[IPTV] ' + err.message);
  res.status(status).json({ error: err.message });
}

// A sync replaces the channel list while it runs, so the lineup can't be
// touched until it is done. Come back when it is.
let retryTimer = null;
function refreshWhenSyncIsDone(tries = 0) {
  if (retryTimer || tries > 80) return;
  retryTimer = setTimeout(async () => {
    retryTimer = null;
    try {
      const r = await require('../jobs/dailySync').refreshIptv();
      if (r && r.skipped && r.reason === 'sync in progress') refreshWhenSyncIsDone(tries + 1);
    } catch (err) {
      console.warn(`[IPTV] refresh failed: ${err.message}`);
    }
  }, 15000);
  retryTimer.unref();
}

// Bring the lineup in line with the source files. Returns what changed.
async function apply(only) {
  const r = await require('../jobs/dailySync').refreshIptv({ only });
  if (r && r.skipped && r.reason === 'sync in progress') {
    refreshWhenSyncIsDone();
    return { pending: true, added: 0, removed: 0 };
  }
  return { pending: false, added: (r && r.added) || 0, removed: (r && r.removed) || 0 };
}

function sourcesPayload() {
  const db = getDb();
  return { sources: iptv.listSources(db), nextStart: iptv.nextStart(db), maxChannels: iptv.MAX_CHANNELS, profiles: profiles.list(db) };
}

// A source may only name profiles that exist
function checkProfiles(config) {
  const known = new Set(profiles.list(getDb()).map((p) => p.id));
  const named = [config && config.profile, ...Object.values((config && config.profiles) || {})].filter((v) => typeof v === 'string' && v);
  const missing = named.find((id) => !known.has(id));
  if (missing) {
    const err = new Error(`There is no stream profile called "${missing}"`);
    err.status = 400;
    throw err;
  }
}

router.get('/sources', (req, res) => {
  res.json(sourcesPayload());
});

router.post('/preview', pluginWriteLimiter, async (req, res) => {
  try {
    res.json(await iptv.preview(req.body && req.body.config ? req.body.config : req.body));
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/sources', pluginWriteLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    if (body.id !== undefined && !validId(body.id)) return res.status(400).json({ error: 'Bad source id' });
    checkProfiles(body.config);
    const saved = iptv.saveSource(body.config, { id: body.id });
    const result = await apply(saved.id);
    console.log(`[IPTV] Saved source "${saved.config.name}" (${saved.file})`);
    res.json({ id: saved.id, ...result, ...sourcesPayload() });
  } catch (err) {
    sendError(res, err);
  }
});

router.delete('/sources/:id', pluginWriteLimiter, async (req, res) => {
  try {
    if (!validId(req.params.id)) return res.status(400).json({ error: 'Bad source id' });
    if (!iptv.deleteSource(req.params.id)) return res.status(404).json({ error: 'That IPTV source no longer exists' });
    const result = await apply();
    console.log(`[IPTV] Removed source ${req.params.id}`);
    res.json({ ...result, ...sourcesPayload() });
  } catch (err) {
    sendError(res, err);
  }
});

router.get('/sources/:id/channels', (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: 'Bad source id' });
  const out = iptv.sourceChannels(getDb(), req.params.id);
  if (!out) return res.status(404).json({ error: 'That IPTV source no longer exists' });
  return res.json(out);
});

router.get('/sources/:id/guide', (req, res) => {
  if (!validId(req.params.id)) return res.status(400).json({ error: 'Bad source id' });
  const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '';
  return res.json({ channels: iptv.searchGuide(req.params.id, q, 50) });
});

router.get('/profiles', (req, res) => {
  res.json({ profiles: profiles.list(getDb()) });
});

router.post('/profiles', pluginWriteLimiter, async (req, res) => {
  try {
    const body = req.body || {};
    if (body.id !== undefined && !profiles.isId(body.id)) return res.status(400).json({ error: 'Bad profile id' });
    const db = getDb();
    const saved = profiles.save(db, body.profile, body.id);
    await db.write();
    console.log(`[IPTV] Saved stream profile "${saved.name}"`);
    res.json({ id: saved.id, profiles: profiles.list(db) });
  } catch (err) {
    sendError(res, err);
  }
});

router.delete('/profiles/:id', pluginWriteLimiter, async (req, res) => {
  try {
    if (!profiles.isId(req.params.id)) return res.status(400).json({ error: 'Bad profile id' });
    const db = getDb();
    if (!profiles.remove(db, req.params.id)) return res.status(404).json({ error: 'That profile no longer exists' });
    await db.write();
    console.log(`[IPTV] Removed stream profile ${req.params.id}`);
    res.json({ profiles: profiles.list(db) });
  } catch (err) {
    sendError(res, err);
  }
});

router.post('/refresh', pluginWriteLimiter, async (req, res) => {
  try {
    const id = req.body && req.body.id;
    if (id !== undefined && !validId(id)) return res.status(400).json({ error: 'Bad source id' });
    const result = await apply(id);
    res.json({ ...result, ...sourcesPayload() });
  } catch (err) {
    sendError(res, err);
  }
});

module.exports = router;
