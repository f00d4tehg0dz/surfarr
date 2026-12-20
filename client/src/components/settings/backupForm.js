// The thinking behind Settings → Backup, kept apart from the markup: reading
// a chosen file and saying what is in it before anything is restored.

export const MAX_BACKUP_BYTES = 24 * 1024 * 1024;

export function fileName(iso) {
  const day = /^\d{4}-\d{2}-\d{2}/.test(String(iso || '')) ? String(iso).slice(0, 10) : 'backup';
  return `surfarr-backup-${day}.json`;
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// { ok: true, backup, lines } or { ok: false, error }
export function readBackup(text) {
  let backup;
  try { backup = JSON.parse(text); } catch { return { ok: false, error: 'That file is not a SurfArr backup (it is not JSON).' }; }
  if (!backup || typeof backup !== 'object' || Array.isArray(backup) || backup.app !== 'surfarr') {
    return { ok: false, error: 'That file is not a SurfArr backup.' };
  }
  if (backup.backupVersion !== 1) return { ok: false, error: 'This backup was made by a newer SurfArr. Update first, then restore it.' };
  const files = backup.files && typeof backup.files === 'object' ? Object.keys(backup.files) : [];
  const configs = files.filter((f) => f.endsWith('.json')).length;
  const channels = Array.isArray(backup.channels) ? backup.channels : [];
  const off = channels.filter((c) => c && c.enabled === false).length;
  const made = /^\d{4}-\d{2}-\d{2}T/.test(String(backup.createdAt || '')) ? String(backup.createdAt).slice(0, 10) : 'an unknown day';
  const lines = [
    `Made on ${made}${backup.version ? ` by SurfArr ${backup.version}` : ''}.`,
    `${count(configs, 'plugin, channel or IPTV source', 'plugins, channels and IPTV sources')} (${count(files.length, 'file', 'files')}).`,
    `Choices for ${count(channels.length, 'channel', 'channels')}${off ? `, ${off} switched off` : ''}.`,
  ];
  const profiles = Array.isArray(backup.iptvProfiles) ? backup.iptvProfiles.length : 0;
  if (profiles) lines.push(`${count(profiles, 'stream profile', 'stream profiles')}.`);
  if (backup.settings && backup.settings.deviceName) lines.push(`Tuner name "${backup.settings.deviceName}".`);
  return { ok: true, backup, lines };
}

// What the server said it did, in a sentence
export function restoredText(result) {
  const r = (result && result.restored) || {};
  const parts = [count(r.files || 0, 'file', 'files'), `${count(r.channels || 0, 'channel choice', 'channel choices')}`];
  if (r.profiles) parts.push(count(r.profiles, 'stream profile', 'stream profiles'));
  let text = `Restored ${parts.join(', ')}. A sync is running to fetch the videos and guides.`;
  if (result && result.restartNeeded) text += ' Restart SurfArr so your TV apps see the same tuner as before.';
  return text;
}
