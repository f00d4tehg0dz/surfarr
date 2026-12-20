'use strict';

// "My channels": make a channel in the dashboard from YouTube and archive.org
// links, without writing plugin files by hand (see channels/myChannels.js).
//
//   GET    /api/mychannels        the channels made here, and what the form needs
//   POST   /api/mychannels        add one, or change one when the body has its "id"
//   DELETE /api/mychannels/:id    remove one
//   POST   /api/mychannels/check  what pasted links hold, before saving anything

const express = require('express');
const { pluginWriteLimiter } = require('../middleware/rateLimits');
const { getDb } = require('../db/lowdb');
const { loadPlugins, PLUGINS_DIR } = require('../plugins/pluginLoader');
const { reconcileChannels, remotePluginChannels } = require('../channels/reconcile');
const iptv = require('../iptv/iptvSources');
const my = require('../channels/myChannels');

const router = express.Router();

// Reload the plugins folder into the lineup, the same way the Plugin Store does
async function reload() {
  const db = getDb();
  db.data.channels = reconcileChannels(db.data.channels, [...loadPlugins(), ...remotePluginChannels(db.data.channels), ...iptv.channelsFromCache(db)], db.data.remoteConfig).channels;
  await db.write();
  return db;
}

// The channel in the lineup that a dashboard-made channel became
const lineupChannel = (db, name) => (db.data.channels || []).find((ch) => ch.isPlugin && ch.id === `ch-plugin-${my.slugify(name)}`);

function describe(db) {
  const channels = my.list(PLUGINS_DIR).map((c) => {
    const ch = lineupChannel(db, c.name);
    return { ...c, channelId: ch ? ch.id : null, videoCount: ch ? (ch.cachedVideos || []).length : 0, lastVideoSync: ch ? ch.lastVideoSync || null : null };
  });
  return {
    channels,
    categories: my.categories(),
    nextNumber: my.nextNumber((db.data.channels || []).map((ch) => ch.channelNumber)),
    limits: { sources: my.MAX_SOURCES, breakSources: my.MAX_BREAK_SOURCES, check: my.MAX_CHECK, name: my.MAX_NAME, minNumber: my.MIN_NUMBER, maxNumber: my.MAX_NUMBER },
  };
}

router.get('/', (req, res) => {
  res.json(describe(getDb()));
});

router.post('/', pluginWriteLimiter, async (req, res) => {
  try {
    const db = getDb();
    const body = req.body;
    const mine = my.list(PLUGINS_DIR);
    let existing = null;
    if (body && body.id !== undefined && body.id !== null && body.id !== '') {
      existing = mine.find((c) => c.id === body.id);
      if (!existing) return res.status(404).json({ error: 'That channel is not one made in the dashboard' });
    }
    // Everything else in the lineup, which the name and number must not collide with
    const self = existing ? lineupChannel(db, existing.name) : null;
    const others = (db.data.channels || []).filter((ch) => ch !== self).map((ch) => ({ channelNumber: ch.channelNumber, name: ch.isPlugin ? ch.name : '' }));
    for (const c of mine) if (c !== existing) others.push({ channelNumber: c.channelNumber, name: c.name });

    const checked = my.validate(body, others);
    if (!checked.ok) return res.status(400).json({ error: checked.error });

    const base = existing ? existing.id : `${my.FILE_PREFIX}${my.slugify(checked.channel.name)}`;
    if (!existing && mine.some((c) => c.id === base)) return res.status(409).json({ error: `There is already a channel called "${checked.channel.name}"` });
    my.save(PLUGINS_DIR, checked.channel, base);

    const after = await reload();
    const ch = lineupChannel(after, checked.channel.name);
    if (ch) {
      // Fetch its videos in the background; the channel shows up straight away
      const { syncChannel } = require('../jobs/dailySync');
      syncChannel(ch.id)
        .then((r) => console.log(`[MyChannels] Synced ${r.count} videos for "${ch.name}" via ${r.source}`))
        .catch((err) => console.warn(`[MyChannels] Could not sync "${ch.name}": ${err.message}`));
    }
    console.log(`[MyChannels] ${existing ? 'Updated' : 'Added'} "${checked.channel.name}" (CH ${checked.channel.channelNumber}), ${checked.channel.sources.length} sources`);
    res.status(existing ? 200 : 201).json({ ok: true, id: base, channelId: ch ? ch.id : null, ...describe(after) });
  } catch (err) {
    console.error('[MyChannels] Save error:', err.message);
    res.status(500).json({ error: 'Could not save the channel' });
  }
});

// Reads the links at YouTube / the Internet Archive and says what is in them.
// Nothing is saved. Slow by nature: each link is a playlist to list.
router.post('/check', pluginWriteLimiter, async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const groups = { sources: body.sources, commercials: body.commercials, bumpers: body.bumpers };
    const given = Object.values(groups).reduce((n, g) => n + (Array.isArray(g) ? g.length : 0), 0);
    if (!given) return res.status(400).json({ error: 'Paste at least one link to check' });
    if (given > my.MAX_CHECK) return res.status(400).json({ error: `Check up to ${my.MAX_CHECK} links at a time` });
    let category = null;
    if (body.category) {
      category = my.categories().find((c) => c.toLowerCase() === String(body.category).toLowerCase()) || null;
      if (!category) return res.status(400).json({ error: 'Unknown channel type' });
    }
    const ytdlp = require('../streaming/ytdlp');
    const archive = require('../content/archive');
    const contentFilter = require('../content/contentFilter');
    const deps = {
      list: (url, showName) => (archive.isArchiveUrl(url) ? archive.listArchive(url, showName, contentFilter) : ytdlp.listPlaylist(url)),
      filter: (videos, opts) => contentFilter.filterVideos(videos, opts),
    };
    const out = {};
    for (const [key, type] of [['sources', category], ['commercials', 'Commercials'], ['bumpers', 'Bumpers']]) {
      if (!Array.isArray(groups[key]) || !groups[key].length) continue;
      const read = my.readLinks(groups[key], 'Link', my.MAX_CHECK, 'A check');
      if (read.error) return res.status(400).json({ error: read.error });
      out[key] = await my.checkLinks(read.list, type, deps);
    }
    res.json({ ok: true, category: category || 'Shows', ...out });
  } catch (err) {
    console.error('[MyChannels] Check error:', err.message);
    res.status(500).json({ error: 'Could not check the links' });
  }
});

router.delete('/:id', pluginWriteLimiter, async (req, res) => {
  try {
    if (!my.remove(PLUGINS_DIR, req.params.id)) return res.status(404).json({ error: 'That channel is not one made in the dashboard' });
    const after = await reload();
    console.log(`[MyChannels] Removed ${req.params.id}`);
    res.json({ ok: true, ...describe(after) });
  } catch (err) {
    console.error('[MyChannels] Remove error:', err.message);
    res.status(500).json({ error: 'Could not remove the channel' });
  }
});

module.exports = router;
