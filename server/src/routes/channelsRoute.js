'use strict';

// GET  /api/channels          — list all channels
// GET  /api/channels/:id      — single channel
// PATCH /api/channels/:id     — update channel settings (enabled, shuffle, etc.)
// GET  /api/channels/nowplaying — current playhead for all enabled channels

const express = require('express');
const router = express.Router();
const { getDb } = require('../db/lowdb');

// List all channels (with optional decade/category filters)
// What the API hands out for a channel. An IPTV channel's stream addresses
// stay on the server: they usually carry the login for the provider, and
// reading the channel list needs no admin key.
function publicChannel(ch) {
  if (!ch || !ch.isIptv) return ch;
  const { streamUrls, ...rest } = ch;
  return { ...rest, streamCount: Array.isArray(streamUrls) ? streamUrls.length : 0 };
}

// An IPTV channel has no clock of ours, but its guide (when it has one)
// says what is on.
function iptvNowPlaying(ch) {
  const on = require('../iptv/iptvSources').onNow(ch);
  return {
    videoId: `iptv:${ch.id}`,
    title: on ? on.title : ch.name,
    seekSeconds: 0,
    duration: 0,
    isLive: true,
    ...(on ? { programme: { title: on.title, desc: on.desc || '', start: on.start, stop: on.stop } } : {}),
  };
}

router.get('/', (req, res) => {
  const db = getDb();
  let channels = db.data.channels;

  if (req.query.decade) {
    channels = channels.filter((c) => c.decade === req.query.decade);
  }
  if (req.query.category) {
    channels = channels.filter((c) => c.category === req.query.category);
  }
  if (req.query.enabled !== undefined) {
    const enabled = req.query.enabled === 'true';
    channels = channels.filter((c) => c.enabled === enabled);
  }
  if (req.query.type === 'plugin') {
    channels = channels.filter((c) => c.isPlugin && !c.isLive);
  } else if (req.query.type === 'live') {
    channels = channels.filter((c) => c.isLive);
  } else if (req.query.type === 'grid') {
    channels = channels.filter((c) => !c.isPlugin && !c.isLive);
  }

  res.json(channels.map(publicChannel));
});

// Now-playing for all enabled channels (lightweight — no cachedVideos array)
router.get('/nowplaying', (req, res) => {
  const db = getDb();
  // Lazy-require to avoid circular dependency at startup
  const virtualClock = require('../channels/virtualClock');

  const result = db.data.channels
    .filter((ch) => ch.enabled && Array.isArray(ch.cachedVideos) && ch.cachedVideos.length > 0)
    .map((ch) => {
      if (ch.isLive) {
        return {
          id: ch.id,
          channelNumber: ch.channelNumber,
          name: ch.name,
          decade: ch.decade,
          category: ch.category || 'Live',
          isPlugin: ch.isPlugin || false,
          isLive: true,
          isOnline: ch.liveOnline !== false,
          isIptv: ch.isIptv || false,
          logoUrl: ch.logoUrl || '',
          nowPlaying: ch.isIptv
            ? iptvNowPlaying(ch) // the dashboard plays it from /stream/<id>?format=mp4
            : ch.liveVideoId
            ? { videoId: ch.liveVideoId, title: (ch.cachedVideos[0] && ch.cachedVideos[0].title) || ch.name, seekSeconds: 0, duration: 0, isLive: true }
            : null,
        };
      }
      const playhead = virtualClock.getPlayheadForChannel(ch);
      return {
        id: ch.id,
        channelNumber: ch.channelNumber,
        name: ch.name,
        decade: ch.decade,
        category: ch.category,
        isPlugin: ch.isPlugin || false,
        isLive: false,
        nowPlaying: playhead
          ? {
              videoId: playhead.video.id,
              title: playhead.video.title,
              seekSeconds: Math.floor(playhead.seekSeconds),
              duration: playhead.video.duration,
            }
          : null,
      };
    });

  res.json(result);
});

// Single channel detail
router.get('/:id', (req, res) => {
  const db = getDb();
  const channel = db.data.channels.find((c) => c.id === req.params.id);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });
  res.json(publicChannel(channel));
});

// Update channel settings (enabled toggle, shuffle, includeCommercials)
router.patch('/:id', async (req, res) => {
  const db = getDb();
  const channel = db.data.channels.find((c) => c.id === req.params.id);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });

  const allowed = ['enabled', 'settings'];
  for (const key of allowed) {
    if (req.body[key] !== undefined) {
      if (key === 'settings' && typeof req.body.settings === 'object') {
        Object.assign(channel.settings, req.body.settings);
      } else {
        channel[key] = req.body[key];
      }
    }
  }

  await db.write();
  res.json(publicChannel(channel));
});

module.exports = router;