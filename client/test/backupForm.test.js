// Settings → Backup: reading a chosen file and describing it.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../src/components/settings/backupForm.js';

const sample = {
  app: 'surfarr', backupVersion: 1, version: '2.1.15', createdAt: '2026-12-20T21:30:00.000Z',
  settings: { deviceName: 'Den TV' },
  channels: [{ id: 'a', enabled: true }, { id: 'b', enabled: false }, { id: 'c', enabled: false }],
  iptvProfiles: [{ id: 'p' }],
  files: { 'my-x.json': '{}', 'my-x.yaml': '', 'provider.json': '{}' },
};

test('the download is named for its day', () => {
  assert.equal(B.fileName('2026-12-20T21:30:00.000Z'), 'surfarr-backup-2026-12-20.json');
  assert.equal(B.fileName(undefined), 'surfarr-backup-backup.json');
  assert.equal(B.fileName('../../etc'), 'surfarr-backup-backup.json');
});

test('a backup is described before it is restored', () => {
  const r = B.readBackup(JSON.stringify(sample));
  assert.equal(r.ok, true);
  assert.deepEqual(r.lines, [
    'Made on 2026-12-20 by SurfArr 2.1.15.',
    '2 plugins, channels and IPTV sources (3 files).',
    'Choices for 3 channels, 2 switched off.',
    '1 stream profile.',
    'Tuner name "Den TV".',
  ]);
  const bare = B.readBackup(JSON.stringify({ app: 'surfarr', backupVersion: 1 }));
  assert.deepEqual(bare.lines, ['Made on an unknown day.', '0 plugins, channels and IPTV sources (0 files).', 'Choices for 0 channels.']);
});

test('what is not a backup is refused with a reason', () => {
  assert.match(B.readBackup('not json at all').error, /not JSON/);
  for (const text of ['null', '[]', '"text"', '{}', '{"app":"other","backupVersion":1}']) assert.equal(B.readBackup(text).error, 'That file is not a SurfArr backup.', text);
  assert.match(B.readBackup(JSON.stringify({ ...sample, backupVersion: 2 })).error, /newer SurfArr/);
});

test('what the restore did, in a sentence', () => {
  assert.equal(B.restoredText({ restored: { files: 3, channels: 41, profiles: 1 }, restartNeeded: true }),
    'Restored 3 files, 41 channel choices, 1 stream profile. A sync is running to fetch the videos and guides. Restart SurfArr so your TV apps see the same tuner as before.');
  assert.equal(B.restoredText({ restored: { files: 1, channels: 1 } }), 'Restored 1 file, 1 channel choice. A sync is running to fetch the videos and guides.');
  assert.match(B.restoredText(undefined), /^Restored 0 files, 0 channel choices\./);
});
