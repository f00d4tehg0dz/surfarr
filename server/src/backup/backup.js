'use strict';

// Backup and restore of a SurfArr setup, as one JSON file: the settings, which
// channels are switched on, your IPTV stream profiles, and every file in the
// plugins folder (plugins, My channels, IPTV sources and their lists).
//
// Not in it: the videos themselves and anything that is fetched again by a
// sync. The file does hold IPTV playlist addresses, which usually carry a
// provider login, so it is to be kept like a password.

const fs = require('fs');
const path = require('path');
const { inside } = require('../pathInside');

const BACKUP_VERSION = 1;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_FILES = 500;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(json|ya?ml)$/;
const SETTINGS_KEYS = ['deviceName', 'streamQuality', 'tunerCount', 'remoteApiUrl', 'remoteApiUrlCustom'];

class BackupError extends Error {}
const fail = (msg) => { throw new BackupError(msg); };

function build(db, pluginsDir, appVersion) {
  const files = {};
  const skipped = [];
  let total = 0;
  if (fs.existsSync(pluginsDir)) {
    for (const name of fs.readdirSync(pluginsDir).sort()) {
      if (!FILE_NAME.test(name)) continue;
      const full = path.join(pluginsDir, name);
      let st;
      try { st = fs.statSync(full); } catch { continue; }
      if (!st.isFile()) continue;
      if (st.size > MAX_FILE_BYTES || total + st.size > MAX_TOTAL_BYTES || Object.keys(files).length >= MAX_FILES) {
        skipped.push(name);
        continue;
      }
      files[name] = fs.readFileSync(full, 'utf8');
      total += st.size;
    }
  }
  const settings = {};
  for (const key of SETTINGS_KEYS) if (db.data.settings && db.data.settings[key] !== undefined) settings[key] = db.data.settings[key];
  return {
    app: 'surfarr',
    backupVersion: BACKUP_VERSION,
    version: appVersion || '',
    createdAt: new Date().toISOString(),
    deviceId: db.data.deviceId || null,
    startEpoch: db.data.startEpoch || null,
    settings,
    channels: (db.data.channels || []).map((ch) => ({
      id: ch.id,
      enabled: ch.enabled !== false,
      settings: { shuffle: ch.settings?.shuffle !== false, includeCommercials: !!ch.settings?.includeCommercials },
    })),
    iptvProfiles: Array.isArray(db.data.iptvProfiles) ? db.data.iptvProfiles : [],
    files,
    ...(skipped.length ? { skipped } : {}),
  };
}

/**
 * Check a backup before anything is touched. Returns the cleaned-up parts to
 * apply; throws BackupError with a sentence for the user otherwise.
 * deps: { qualities: [..], invalidApiUrls(v) → [..], normalizeProfile(p) → profile, isProfileId(id) }
 */
function check(backup, deps) {
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)) fail('That is not a SurfArr backup file');
  if (backup.app !== 'surfarr') fail('That is not a SurfArr backup file');
  if (backup.backupVersion !== BACKUP_VERSION) fail('This backup was made by a newer SurfArr. Update first, then restore it.');

  const files = {};
  let total = 0;
  const given = backup.files === undefined ? {} : backup.files;
  if (!given || typeof given !== 'object' || Array.isArray(given)) fail('The backup\'s files are not readable');
  const names = Object.keys(given);
  if (names.length > MAX_FILES) fail(`A backup can hold up to ${MAX_FILES} files`);
  for (const name of names) {
    const text = given[name];
    if (!FILE_NAME.test(name)) fail(`The backup has a file with a name that is not allowed: ${String(name).slice(0, 60)}`);
    if (typeof text !== 'string') fail(`The file ${name} in the backup is not text`);
    const bytes = Buffer.byteLength(text, 'utf8');
    total += bytes;
    if (bytes > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES) fail(`The file ${name} in the backup is too large`);
    if (name.endsWith('.json')) {
      let parsed;
      try { parsed = JSON.parse(text); } catch { fail(`The file ${name} in the backup is not valid JSON`); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) fail(`The file ${name} in the backup is not a config`);
    }
    files[name] = text;
  }

  const settings = {};
  const s = backup.settings && typeof backup.settings === 'object' && !Array.isArray(backup.settings) ? backup.settings : {};
  if (s.deviceName !== undefined) {
    if (typeof s.deviceName !== 'string' || !s.deviceName.trim() || s.deviceName.trim().length > 60 || /[\0-\x1f<>]/.test(s.deviceName)) fail('The backup\'s device name is not valid');
    settings.deviceName = s.deviceName.trim();
  }
  if (s.streamQuality !== undefined) {
    if (typeof s.streamQuality !== 'string' || !deps.qualities.includes(s.streamQuality)) fail('The backup\'s stream quality is not one this version knows');
    settings.streamQuality = s.streamQuality;
  }
  if (s.tunerCount !== undefined) {
    const n = parseInt(s.tunerCount, 10);
    if (!Number.isFinite(n) || n < 1 || n > 32) fail('The backup\'s tuner count is not valid');
    settings.tunerCount = n;
  }
  // The list of APIs is only restored when it was typed into the dashboard;
  // otherwise this install keeps the one from its own environment.
  if (s.remoteApiUrlCustom === true && typeof s.remoteApiUrl === 'string' && s.remoteApiUrl.trim()) {
    if (deps.invalidApiUrls(s.remoteApiUrl).length) fail('The backup\'s API address is not a valid http(s) URL');
    settings.remoteApiUrl = s.remoteApiUrl;
  }

  const channels = [];
  for (const c of Array.isArray(backup.channels) ? backup.channels.slice(0, 20000) : []) {
    if (!c || typeof c.id !== 'string' || c.id.length > 200) continue;
    const choice = { id: c.id, enabled: c.enabled !== false };
    if (c.settings && typeof c.settings === 'object') {
      choice.settings = {};
      if (typeof c.settings.shuffle === 'boolean') choice.settings.shuffle = c.settings.shuffle;
      if (typeof c.settings.includeCommercials === 'boolean') choice.settings.includeCommercials = c.settings.includeCommercials;
    }
    channels.push(choice);
  }

  const iptvProfiles = [];
  for (const p of Array.isArray(backup.iptvProfiles) ? backup.iptvProfiles.slice(0, 100) : []) {
    if (!p || !deps.isProfileId(p.id)) continue;
    let clean;
    try { clean = deps.normalizeProfile(p); } catch { fail(`The stream profile "${String(p.name || p.id).slice(0, 40)}" in the backup is not valid`); }
    iptvProfiles.push({ id: p.id, ...clean });
  }

  const deviceId = typeof backup.deviceId === 'string' && /^[0-9A-F]{8}$/.test(backup.deviceId) ? backup.deviceId : null;
  const startEpoch = Number.isFinite(backup.startEpoch) && backup.startEpoch > 0 && backup.startEpoch <= Date.now() ? backup.startEpoch : null;
  return { files, settings, channels, iptvProfiles, deviceId, startEpoch };
}

// Switch channels on or off the way the backup had them. Returns how many matched.
function applyChoices(db, choices) {
  const byId = new Map((db.data.channels || []).map((ch) => [ch.id, ch]));
  let applied = 0;
  for (const c of choices) {
    const ch = byId.get(c.id);
    if (!ch) continue;
    ch.enabled = c.enabled;
    if (c.settings) ch.settings = { ...(ch.settings || {}), ...c.settings };
    applied++;
  }
  return applied;
}

// Writes the backup's files into the plugins folder. Files already there
// with other names are left alone.
function writeFiles(pluginsDir, files) {
  fs.mkdirSync(pluginsDir, { recursive: true });
  let written = 0;
  for (const [name, text] of Object.entries(files)) {
    const target = FILE_NAME.test(name) ? inside(pluginsDir, name) : null;
    if (!target) continue;
    fs.writeFileSync(target, text, 'utf8');
    written++;
  }
  return written;
}

module.exports = { build, check, applyChoices, writeFiles, BackupError, BACKUP_VERSION, MAX_FILE_BYTES, MAX_TOTAL_BYTES, MAX_FILES, FILE_NAME };
