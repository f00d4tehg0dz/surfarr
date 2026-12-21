'use strict';

// The web app: every route, in the order requests meet them.
//
// Kept apart from index.js (which boots the database, the tuner discovery and
// the scheduler) so the whole thing can be stood up in a test, with the same
// guards and the same error answers the real server gives.

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const config = require('./config');
const { guardApi, adminTokenConfigured } = require('./middleware/requireAdmin');
const { debugLimiter, pageLimiter } = require('./middleware/rateLimits');
const { getDb } = require('./db/lowdb');
const streamManager = require('./streaming/streamManager');
const pkg = require('../package.json');

/**
 * @param {{ publicDir?: string }} [opts] where the built dashboard lives
 * @returns {import('express').Express}
 */
function createApp(opts = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Behind a reverse proxy: TRUST_PROXY=1 (or a hop count / subnet) so req.ip
  // is the real client — required for the local-network admin check.
  if (process.env.TRUST_PROXY && process.env.TRUST_PROXY !== '0' && process.env.TRUST_PROXY !== 'false') {
    const tp = process.env.TRUST_PROXY;
    app.set('trust proxy', /^\d+$/.test(tp) ? parseInt(tp, 10) : tp === 'true' ? true : tp);
  }
  app.use(cors());
  // Picking a few thousand channels out of a playlist is a long list
  app.use('/api/iptv', express.json({ limit: '2mb' }));
  // A backup carries every file in the plugins folder
  app.use('/api/backup', express.json({ limit: '25mb' }));
  app.use(express.json());

  // HDHomeRun device endpoints (no /api prefix — Plex/Jellyfin expect root paths)
  app.use('/', require('./hdhr/discoverRoute'));
  app.use('/', require('./hdhr/lineupRoute'));
  app.use('/', require('./epg/epgRoute'));
  app.use('/', require('./routes/m3uRoute'));
  // Channel logo tiles for the guide and the M3U (Emby, Jellyfin, IPTV players)
  app.use('/', require('./hdhr/channelLogo'));

  // Stream endpoint
  app.use('/stream', require('./routes/streamRoute'));
  app.use('/hls', require('./routes/hlsRoute'));

  // JSON API for the React dashboard. Reads are open; changes (and debug
  // tools) need the local network or ADMIN_TOKEN — see middleware/requireAdmin.
  app.use('/api', guardApi);
  app.use('/api/channels', require('./routes/channelsRoute'));
  app.use('/api/settings', require('./routes/settingsRoute'));
  app.use('/api/reports', require('./reports/reportRoute'));
  app.use('/api/debug', debugLimiter, require('./routes/debugRoute'));
  app.use('/api/plugins', require('./routes/pluginRepoRoute'));
  app.use('/api/mychannels', require('./routes/myChannelsRoute'));
  app.use('/api/backup', require('./routes/backupRoute'));
  app.use('/api/iptv', require('./routes/iptvRoute'));

  // Status endpoint
  app.get('/api/status', (req, res) => {
    res.json({
      status: 'ok',
      version: pkg.version,
      platform: `${process.platform}/${process.arch}`,
      deviceId: config.deviceId,
      deviceName: getDb().data.settings.deviceName || config.deviceName,
      activeStreams: streamManager.getActiveStreamCount(),
      adminMode: adminTokenConfigured ? 'token' : 'local-network',
      recentlyFailedVideos: streamManager.getRecentlyFailedCount(),
      binaries: {
        ffmpeg: config.ffmpegPath,
        ytdlp: [config.ytdlpPath, ...config.ytdlpPrefixArgs].join(' '),
        warnings: config.binaryWarnings,
      },
      uptime: Math.floor(process.uptime()),
    });
  });

  // Anything else under /api or /stream is not a page: answer in JSON,
  // whatever the method (a stray POST used to get Express's HTML "Cannot POST")
  app.use(['/api', '/stream'], (req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Serve React dashboard (production build)
  const clientDist = opts.publicDir || path.join(__dirname, '../public');
  const indexPath = path.join(clientDist, 'index.html');
  app.use(express.static(clientDist));
  app.get('*', pageLimiter, (req, res) => {
    if (!fs.existsSync(indexPath)) {
      return res.status(404).send('Dashboard not built yet. Run: npm run build in client/');
    }
    res.sendFile(indexPath);
  });

  app.use(errorHandler);
  return app;
}

// Last stop for anything a route threw or passed to next(err). Without it
// Express answers with an HTML page, and outside production that page carries
// a stack trace. The dashboard and every API client expect JSON.
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err.status || err.statusCode) ? err.status || err.statusCode : 500;
  let message;
  if (err.type === 'entity.parse.failed') message = 'The request body is not valid JSON';
  else if (err.type === 'entity.too.large') message = 'The request body is too large';
  else if (status >= 500) message = 'Something went wrong on the server';
  else message = err.message || 'Bad request';
  if (status >= 500) console.error('[HTTP] %s %s failed: %s', req.method, req.path, err.stack || err.message);
  return res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
}

module.exports = { createApp, errorHandler };
