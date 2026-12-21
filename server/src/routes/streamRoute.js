'use strict';

// GET /stream/:channelId
// Returns a continuous MPEG-TS stream for the requested channel.
// Plex/Jellyfin request this URL when the user tunes to a channel.
//
// GET /stream/:channelId?timeline=continuous
// The same, with the clock kept running across the joins between videos
// (streaming/tsTimeline.js), for apps that play the stream themselves.
//
// GET /stream/:channelId?format=mp4
// The same IPTV channel as fragmented MP4, for the dashboard's <video>
// player (a browser can't play MPEG-TS). Other channels ignore it.

const express = require('express');
const router = express.Router();
const streamManager = require('../streaming/streamManager');
const { getDb } = require('../db/lowdb');
const config = require('../config');
const { applyToResponse } = require('../streaming/tsTimeline');

router.get('/:channelId', async (req, res) => {
  const db = getDb();
  const settings = db.data.settings;

  // Enforce tuner count limit
  const activeCount = streamManager.getActiveStreamCount();
  const maxTuners = settings.tunerCount || config.tunerCount;

  if (activeCount >= maxTuners) {
    return res.status(503).json({
      error: `All ${maxTuners} tuners are in use. Try again later.`,
    });
  }

  const mp4 = req.query.format === 'mp4';
  if (!mp4 && req.query.timeline === 'continuous') applyToResponse(res);

  try {
    await streamManager.startChannelStream(req.params.channelId, res, { format: mp4 ? 'mp4' : 'ts' });
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({ error: err.message });
    }
  }
});

module.exports = router;