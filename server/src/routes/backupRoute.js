'use strict';

// Backup and restore (see backup/backup.js). Both are POSTs so that they go
// through the admin guard: a backup holds IPTV addresses with logins in them.
//
//   POST /api/backup/export    the backup, as a JSON download
//   POST /api/backup/restore   body: a backup file's contents

const express = require('express');
const { pluginWriteLimiter } = require('../middleware/rateLimits');
const { getDb } = require('../db/lowdb');
const config = require('../config');
const { loadPlugins, PLUGINS_DIR } = require('../plugins/pluginLoader');
const { reconcileChannels, remotePluginChannels } = require('../channels/reconcile');
const iptv = require('../iptv/iptvSources');
const profiles = require('../iptv/profiles');
const backup = require('../backup/backup');

const router = express.Router();
const appVersion = () => { try { return require('../../package.json').version; } catch { return ''; } };

router.post('/export', pluginWriteLimiter, (req, res) => {
  try {
    const data = backup.build(getDb(), PLUGINS_DIR, appVersion());
    res.setHeader('Content-Disposition', `attachment; filename="surfarr-backup-${data.createdAt.slice(0, 10)}.json"`);
    res.json(data);
  } catch (err) {
    console.error('[Backup] Export error:', err.message);
    res.status(500).json({ error: 'Could not make the backup' });
  }
});

router.post('/restore', pluginWriteLimiter, async (req, res) => {
  let parts;
  try {
    const { FORMAT_MAP } = require('../streaming/ytdlp');
    parts = backup.check(req.body, {
      qualities: Object.keys(FORMAT_MAP),
      invalidApiUrls: (v) => config.invalidApiUrls(v),
      normalizeProfile: (p) => profiles.normalize(p),
      isProfileId: (id) => profiles.isId(id) && !profiles.BUILT_IN.some((b) => b.id === id),
    });
  } catch (err) {
    if (err instanceof backup.BackupError) return res.status(400).json({ error: err.message });
    console.error('[Backup] Restore check error:', err.message);
    return res.status(500).json({ error: 'Could not read the backup' });
  }

  try {
    const db = getDb();
    const files = backup.writeFiles(PLUGINS_DIR, parts.files);

    Object.assign(db.data.settings, parts.settings);
    if (parts.settings.streamQuality) config.streamQuality = parts.settings.streamQuality;
    if (parts.settings.remoteApiUrl) {
      config.setRemoteApiUrls(config.parseApiUrls(parts.settings.remoteApiUrl));
      db.data.settings.remoteApiUrlCustom = true;
      require('../api/cache').invalidate();
    }
    if (parts.iptvProfiles.length) db.data.iptvProfiles = parts.iptvProfiles;
    if (parts.startEpoch) db.data.startEpoch = parts.startEpoch;
    // The tuner's id: keeping it means Plex, Jellyfin and Emby see the same
    // tuner they already know. DEVICE_ID in the environment always wins.
    let restartNeeded = false;
    if (parts.deviceId && !process.env.DEVICE_ID && db.data.deviceId !== parts.deviceId) {
      db.data.deviceId = parts.deviceId;
      restartNeeded = true;
    }

    db.data.channels = reconcileChannels(db.data.channels, [...loadPlugins(), ...remotePluginChannels(db.data.channels), ...iptv.channelsFromCache(db)], db.data.remoteConfig).channels;
    const applied = backup.applyChoices(db, parts.channels);
    await db.write();

    // Fetch everything the restored setup points at. Channels that only
    // exist after that (IPTV, packs from the API) get their choices then.
    const { runDailySync } = require('../jobs/dailySync');
    runDailySync()
      .then(async () => {
        const later = backup.applyChoices(getDb(), parts.channels);
        await getDb().write();
        console.log(`[Backup] Sync after restore done, ${later} channel choices in place`);
      })
      .catch((err) => console.error('[Backup] Sync after restore failed:', err.message));

    console.log(`[Backup] Restored ${files} files, ${Object.keys(parts.settings).length} settings, ${applied} channel choices`);
    res.json({
      ok: true,
      restored: { files, settings: Object.keys(parts.settings), profiles: parts.iptvProfiles.length, channels: applied, channelsInBackup: parts.channels.length },
      restartNeeded,
      syncStarted: true,
    });
  } catch (err) {
    console.error('[Backup] Restore error:', err.message);
    res.status(500).json({ error: 'The backup was read but could not be put in place. Check the server log.' });
  }
});

module.exports = router;
