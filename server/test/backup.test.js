'use strict';

// Backup and restore: what goes into the file, what a restore refuses, and a
// full round trip onto an empty install.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { stubDb, tmpDir, quiet } = require('./helpers');

const dir = tmpDir();
process.env.PLUGINS_DIR = dir;
process.env.REMOTE_API_URL = '';
delete process.env.DEVICE_ID;

const PL = 'PLabcdefghijklmnopqrstuvwxyz012345';
const fresh = () => ({
  deviceId: '1234ABCD',
  startEpoch: 1700000000000,
  settings: { deviceName: 'Den TV', streamQuality: '720p', tunerCount: 3, remoteApiUrl: '', remoteApiUrlCustom: false, somethingInternal: 'x' },
  channels: [
    { id: 'ch-90s-cartoons', channelNumber: 12, name: '90s Cartoons', enabled: false, settings: { shuffle: true, includeCommercials: true }, cachedVideos: [{ id: 'aaaaaaaaaaa' }] },
    { id: 'ch-80s-cartoons', channelNumber: 20, name: '80s Cartoons', enabled: true, settings: { shuffle: false, includeCommercials: false }, cachedVideos: [] },
  ],
  iptvProfiles: [{ id: 'my-provider', name: 'My provider', mode: 'ffmpeg', userAgent: 'VLC/3.0' }],
  reports: [{ videoId: 'aaaaaaaaaaa' }],
  remoteConfig: null,
});
const db = stubDb(fresh());
const dailySync = require('../src/jobs/dailySync');
const realSync = dailySync.runDailySync;
let syncs = 0;
dailySync.runDailySync = async () => { syncs++; return { syncedCount: 0, errorCount: 0 }; };
const backup = require('../src/backup/backup');
const profiles = require('../src/iptv/profiles');

const deps = {
  qualities: ['480p', '720p', '1080p'],
  invalidApiUrls: (v) => String(v).split(',').map((u) => u.trim()).filter((u) => !/^https?:\/\/\S+$/.test(u)),
  normalizeProfile: (p) => profiles.normalize(p),
  isProfileId: (id) => profiles.isId(id),
};
function fill() {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true });
  fs.writeFileSync(path.join(dir, 'my-saturday-night.json'), JSON.stringify({ name: 'Saturday Night', channelNumber: 300, yamlFile: 'my-saturday-night.yaml', custom: true }));
  fs.writeFileSync(path.join(dir, 'my-saturday-night.yaml'), `Doug - https://www.youtube.com/playlist?list=${PL}\n`);
  fs.writeFileSync(path.join(dir, 'provider.json'), JSON.stringify({ name: 'Provider', iptv: 'https://provider.example/get.php?username=u&password=p' }));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not part of a setup');
  fs.writeFileSync(path.join(dir, '.hidden.json'), '{}');
  fs.mkdirSync(path.join(dir, 'folder.json'));
}

let server;
let base;
test.before(async () => {
  const app = express();
  app.use('/api/backup', express.json({ limit: '25mb' }));
  app.use('/api/backup', require('../src/routes/backupRoute'));
  await new Promise((r) => {
    server = app.listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${server.address().port}/api/backup`;
});
test.after(async () => {
  dailySync.runDailySync = realSync;
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});
const post = async (url, body) => {
  const q = quiet();
  try {
    const res = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    return { status: res.status, headers: res.headers, data: await res.json() };
  } finally {
    q.restore();
  }
};
const settle = () => new Promise((r) => setTimeout(r, 30));

test('what goes into a backup, and what stays out', () => {
  fill();
  const b = backup.build(db, dir, '2.1.15');
  assert.deepEqual([b.app, b.backupVersion, b.version, b.deviceId, b.startEpoch], ['surfarr', 1, '2.1.15', '1234ABCD', 1700000000000]);
  assert.ok(Date.now() - new Date(b.createdAt).getTime() < 5000);
  assert.deepEqual(b.settings, { deviceName: 'Den TV', streamQuality: '720p', tunerCount: 3, remoteApiUrl: '', remoteApiUrlCustom: false }, 'only the settings a person sets');
  assert.deepEqual(b.channels, [
    { id: 'ch-90s-cartoons', enabled: false, settings: { shuffle: true, includeCommercials: true } },
    { id: 'ch-80s-cartoons', enabled: true, settings: { shuffle: false, includeCommercials: false } },
  ], 'choices only: no videos, no schedule');
  assert.deepEqual(b.iptvProfiles, db.data.iptvProfiles);
  assert.deepEqual(Object.keys(b.files), ['my-saturday-night.json', 'my-saturday-night.yaml', 'provider.json'], 'configs and lists; no other files, hidden files or folders');
  assert.match(b.files['my-saturday-night.yaml'], /^Doug - https/);
  assert.equal('reports' in b || 'skipped' in b, false);
  assert.ok(JSON.stringify(b).length < 5000);
  // A missing plugins folder is an empty set of files, not an error
  assert.deepEqual(backup.build(db, path.join(dir, 'nope'), '1').files, {});
});

test('a file too big for a backup is named, not silently dropped', () => {
  fill();
  fs.writeFileSync(path.join(dir, 'huge.yaml'), 'x'.repeat(backup.MAX_FILE_BYTES + 1));
  const b = backup.build(db, dir, '1');
  assert.deepEqual(b.skipped, ['huge.yaml']);
  assert.equal('huge.yaml' in b.files, false);
});

test('a restore refuses what is not a sound backup, before touching anything', () => {
  fill();
  const good = backup.build(db, dir, '2.1.15');
  const refuse = (change, re) => {
    const b = JSON.parse(JSON.stringify(good));
    change(b);
    assert.throws(() => backup.check(b, deps), (e) => e instanceof backup.BackupError && re.test(e.message), String(re));
  };
  for (const junk of [null, 'text', [], 42, {}, { app: 'other', backupVersion: 1 }]) {
    assert.throws(() => backup.check(junk, deps), /not a SurfArr backup file/);
  }
  refuse((b) => { b.backupVersion = 2; }, /newer SurfArr/);
  refuse((b) => { b.files = ['a']; }, /files are not readable/);
  for (const name of ['../evil.json', '..\\evil.json', '/etc/cron.d/x.json', '.env.json', 'a/b.yaml', 'run.sh', 'x.json.exe', 'nul\0.json', '']) {
    refuse((b) => { b.files[name] = '{}'; }, /name that is not allowed/);
  }
  refuse((b) => { b.files['a.json'] = { nested: true }; }, /a\.json in the backup is not text/);
  refuse((b) => { b.files['a.json'] = '{not json'; }, /a\.json in the backup is not valid JSON/);
  refuse((b) => { b.files['a.json'] = '[1,2]'; }, /a\.json in the backup is not a config/);
  refuse((b) => { b.files['a.yaml'] = 'x'.repeat(backup.MAX_FILE_BYTES + 1); }, /too large/);
  refuse((b) => { for (let i = 0; i < 501; i++) b.files[`f${i}.yaml`] = ''; }, /up to 500 files/);
  refuse((b) => { b.settings.deviceName = '<script>'; }, /device name/);
  refuse((b) => { b.settings.streamQuality = 'constructor'; }, /stream quality/);
  refuse((b) => { b.settings.tunerCount = 99; }, /tuner count/);
  refuse((b) => { b.settings.remoteApiUrlCustom = true; b.settings.remoteApiUrl = 'javascript:alert(1)'; }, /API address/);
  refuse((b) => { b.iptvProfiles = [{ id: 'bad-one', name: '' }]; }, /stream profile/);
});

test('a sound backup comes through the check cleaned up', () => {
  fill();
  const b = backup.build(db, dir, '2.1.15');
  b.settings.remoteApiUrl = 'https://someone-elses-api.example';
  b.channels.push({ id: 'ch-x', enabled: 'yes', settings: { shuffle: 'no', extra: 1 } }, { id: 42 }, null, 'text');
  b.iptvProfiles.push({ id: 'NOT AN ID', name: 'skipped' });
  b.deviceId = 'not-hex';
  b.startEpoch = Date.now() + 1e9;
  b.extra = { ignored: true };
  const parts = backup.check(b, deps);
  assert.deepEqual(Object.keys(parts.files), ['my-saturday-night.json', 'my-saturday-night.yaml', 'provider.json']);
  assert.deepEqual(parts.settings, { deviceName: 'Den TV', streamQuality: '720p', tunerCount: 3 }, 'an API list that was not typed into the dashboard is not carried over');
  assert.deepEqual(parts.channels.map((c) => c.id), ['ch-90s-cartoons', 'ch-80s-cartoons', 'ch-x']);
  assert.deepEqual(parts.channels[2], { id: 'ch-x', enabled: true, settings: {} });
  assert.deepEqual(parts.iptvProfiles.map((p) => p.id), ['my-provider']);
  assert.deepEqual([parts.deviceId, parts.startEpoch], [null, null], 'a bad id or a start time in the future is left out');
});

test('export over HTTP is a download', async () => {
  fill();
  const r = await post('/export');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /^attachment; filename="surfarr-backup-\d{4}-\d{2}-\d{2}\.json"$/);
  assert.equal(r.data.app, 'surfarr');
  assert.match(r.data.version, /^\d+\.\d+\.\d+$/);
  assert.equal(Object.keys(r.data.files).length, 3);
});

test('round trip: a backup restored onto a fresh install brings the setup back', async () => {
  fill();
  const saved = (await post('/export')).data;

  // A different machine: empty plugins folder, default settings, a new id
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true });
  fs.writeFileSync(path.join(dir, 'already-here.yaml'), 'Mine - https://youtu.be/dQw4w9WgXcQ\n');
  db.data = { ...fresh(), deviceId: 'FFFF0000', startEpoch: Date.now(), iptvProfiles: [],
    settings: { deviceName: 'SurfArr', streamQuality: '1080p', tunerCount: 4, remoteApiUrl: '', remoteApiUrlCustom: false } };
  db.data.channels.forEach((c) => { c.enabled = true; c.settings = { shuffle: true, includeCommercials: false }; });
  syncs = 0;

  const r = await post('/restore', saved);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, {
    ok: true,
    restored: { files: 3, settings: ['deviceName', 'streamQuality', 'tunerCount'], profiles: 1, channels: 2, channelsInBackup: 2 },
    restartNeeded: true,
    syncStarted: true,
  });
});

test('after that restore: files, settings, choices, the tuner id and the new channel are in place', async () => {
  await settle();
  assert.deepEqual(fs.readdirSync(dir).sort(), ['already-here.yaml', 'my-saturday-night.json', 'my-saturday-night.yaml', 'provider.json'], 'what was already in the folder stays');
  assert.deepEqual([db.data.settings.deviceName, db.data.settings.streamQuality, db.data.settings.tunerCount], ['Den TV', '720p', 3]);
  assert.deepEqual([db.data.deviceId, db.data.startEpoch], ['1234ABCD', 1700000000000]);
  assert.deepEqual(db.data.iptvProfiles.map((p) => [p.id, p.name]), [['my-provider', 'My provider']]);
  const by = Object.fromEntries(db.data.channels.map((c) => [c.id, c]));
  assert.deepEqual([by['ch-90s-cartoons'].enabled, by['ch-90s-cartoons'].settings.includeCommercials], [false, true]);
  assert.equal(by['ch-80s-cartoons'].settings.shuffle, false);
  assert.equal(by['ch-plugin-saturday-night'].channelNumber, 300, 'the channel made in the dashboard is back in the lineup');
  assert.equal(syncs, 1, 'and a sync was started to fetch its videos');
});

test('a bad backup over HTTP changes nothing', async () => {
  const before = [fs.readdirSync(dir).sort().join(), JSON.stringify(db.data.settings)];
  let r = await post('/restore', { app: 'surfarr', backupVersion: 1, files: { '../../etc/passwd.json': '{}' } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /name that is not allowed/);
  r = await post('/restore', { hello: 'world' });
  assert.deepEqual([r.status, r.data.error], [400, 'That is not a SurfArr backup file']);
  assert.deepEqual([fs.readdirSync(dir).sort().join(), JSON.stringify(db.data.settings)], before);
});

test('DEVICE_ID in the environment is not overridden by a backup', async () => {
  process.env.DEVICE_ID = 'AAAA1111';
  db.data.deviceId = 'AAAA1111';
  try {
    const r = await post('/restore', { app: 'surfarr', backupVersion: 1, deviceId: '1234ABCD', files: {} });
    assert.deepEqual([r.status, r.data.restartNeeded, db.data.deviceId], [200, false, 'AAAA1111']);
  } finally {
    delete process.env.DEVICE_ID;
  }
});
