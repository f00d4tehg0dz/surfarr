'use strict';

// SurfArr Server — Boot sequence:
//   1. Load config + .env, resolve external binaries (yt-dlp / ffmpeg)
//   2. Initialize LowDB (create/seed db.json if absent)
//   3. Start discovery responders (HDHomeRun UDP 65001 + SSDP 1900)
//   4. Start Express HTTP server
//   5. Register all routes
//   6. Register cron jobs (dailySync, cleanup, EPG refresh)

const { createApp } = require('./app');

const config = require('./config');
const { probeVersion } = require('./binaries');
const { initDb, getDb } = require('./db/lowdb');
const { initSSDP } = require('./hdhr/ssdp');
const { initHdhrDiscovery } = require('./hdhr/discovery');
const { initScheduler } = require('./jobs/scheduler');
const streamManager = require('./streaming/streamManager');
const ytdlp = require('./streaming/ytdlp');

// Routes

const pkg = require('../package.json');

function logBinaries() {
  for (const w of config.binaryWarnings) console.warn(`[Boot] ⚠ ${w}`);

  const ff = probeVersion(config.ffmpegPath, [], '-version');
  console.log(
    `[Boot] ffmpeg: ${config.ffmpegPath} ${ff.ok ? `(v${ff.version})` : '— NOT WORKING: ' + (ff.error || 'unknown error')} [${config.ffmpegSource}]`
  );

  const yt = probeVersion(config.ytdlpPath, config.ytdlpPrefixArgs);
  const ytCmd = [config.ytdlpPath, ...config.ytdlpPrefixArgs].join(' ');
  console.log(
    `[Boot] yt-dlp: ${ytCmd} ${yt.ok ? `(${yt.version})` : '— NOT WORKING: ' + (yt.error || 'unknown error')} [${config.ytdlpSource}]`
  );
  if (config.ytdlpCookies) console.log(`[Boot] yt-dlp cookies: ${config.ytdlpCookies}`);
  if (config.ytdlpExtraArgs.length) console.log(`[Boot] yt-dlp extra args: ${config.ytdlpExtraArgs.join(' ')}`);

  if (!ff.ok || !yt.ok) {
    console.warn('[Boot] ⚠ Streams will fail until the binaries above are fixed. See /api/debug/binaries.');
  }

  // Async capability probe — logs which JS runtime yt-dlp will use
  ytdlp.probe().then((caps) => {
    if (!caps.ok) return;
    if (caps.supportsJsRuntimes) {
      console.log(`[Boot] yt-dlp JS runtime: ${caps.jsRuntimeArgs.length ? caps.jsRuntimeArgs.join(' ') : 'default (deno if installed)'}`);
    } else {
      console.warn('[Boot] ⚠ yt-dlp is too old to know about --js-runtimes. Update it (yt-dlp -U) or YouTube playback will degrade.');
    }
  });
}

async function main() {
  console.log(`🎬 SurfArr ${pkg.version} starting on ${process.platform}/${process.arch} (node ${process.version})...`);

  // --- Step 1: Binaries ---
  logBinaries();

  // --- Step 2: Database ---
  await initDb();
  console.log(`[Boot] Database ready (${config.dbPath}).`);

  // --- Step 3: Discovery (UDP) ---
  const hostIp = config.getLocalIp();
  const db = getDb();
  const tunerCount = () => db.data.settings.tunerCount || config.tunerCount;
  const hostAddress = config.getAdvertiseUrl(config.port);
  if (config.enableHdhrDiscovery) {
    try {
      initHdhrDiscovery({ baseUrl: hostAddress, getDeviceId: () => config.deviceId, getTunerCount: tunerCount });
    } catch (err) {
      console.warn('[Boot] HDHomeRun discovery failed to start (non-fatal):', err.message);
    }
  }
  if (config.enableSsdp) {
    try {
      initSSDP(hostAddress, config.deviceId);
    } catch (err) {
      console.warn('[Boot] SSDP failed to start (non-fatal):', err.message);
    }
  }

  // --- Step 4: Express ---
  const app = createApp();

  const server = app.listen(config.port, config.host, () => {
    console.log(`[Boot] HTTP server listening on http://${hostIp}:${config.port}`);
    console.log(`[Boot] HDHomeRun device ID: ${config.deviceId}`);
    console.log(`[Boot] Dashboard: http://${hostIp}:${config.port}`);
    console.log(`[Boot] EPG:       http://${hostIp}:${config.port}/epg.xml`);
    console.log(`[Boot] M3U:       ${hostAddress}/lineup.m3u`);
  });
  // Streams are long-lived; never let Node time out an idle tuner connection.
  server.keepAliveTimeout = 0;
  server.headersTimeout = 0;
  server.requestTimeout = 0;

  // --- Step 5: Cron jobs ---
  initScheduler();

  // First-boot / never-synced: kick off a background sync so the lineup isn't
  // a wall of 503s until 3 AM rolls around.
  if (!db.data.lastSync) {
    console.log('[Boot] No prior sync detected — running initial sync in background...');
    setImmediate(async () => {
      try {
        const { runDailySync } = require('./jobs/dailySync');
        await runDailySync();
      } catch (err) {
        console.error('[Boot] Initial sync failed:', err.message);
      }
    });
  }

  const shutdown = (signal) => {
    console.log(`[Boot] ${signal} received — shutting down`);
    // Viewers' FFmpeg processes are ours to stop; left alone they outlive us
    require('./streaming/hls').stopAll();
    const stopped = streamManager.stopAll();
    if (stopped) console.log(`[Boot] Stopped ${stopped} running stream(s)`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  console.log('✅ SurfArr ready.\n');
}

// One promise nobody was waiting on must not take the TV down with it. Node
// would exit on an unhandled rejection; a media server is better off logging
// it and staying on the air.
process.on('unhandledRejection', (reason) => {
  console.error('[Boot] Unhandled rejection (server keeps running):', reason && reason.stack ? reason.stack : reason);
});

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
