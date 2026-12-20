import { useRef, useState } from 'react';
import { useExportBackup, useRestoreBackup } from '../../hooks/useBackup';
import { MAX_BACKUP_BYTES, fileName, readBackup, restoredText } from './backupForm';

// Settings → Backup. One file with the whole setup: settings, which channels
// are on, My channels, plugins, IPTV sources and stream profiles.

const errorText = (err) => err?.response?.data?.error || err?.message || 'Something went wrong';

function download(backup) {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName(backup.createdAt);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function BackupPanel() {
  const exporter = useExportBackup();
  const restorer = useRestoreBackup();
  const picker = useRef(null);
  const [chosen, setChosen] = useState(null); // { name, backup, lines } or { name, error }

  const busy = exporter.isPending || restorer.isPending;
  const clear = () => {
    setChosen(null);
    if (picker.current) picker.current.value = '';
  };
  const pick = (e) => {
    const file = e.target.files && e.target.files[0];
    restorer.reset();
    if (!file) return setChosen(null);
    if (file.size > MAX_BACKUP_BYTES) return setChosen({ name: file.name, error: 'That file is too large to be a SurfArr backup.' });
    const reader = new FileReader();
    reader.onload = () => {
      const read = readBackup(String(reader.result || ''));
      setChosen(read.ok ? { name: file.name, backup: read.backup, lines: read.lines } : { name: file.name, error: read.error });
    };
    reader.onerror = () => setChosen({ name: file.name, error: 'Could not read that file.' });
    reader.readAsText(file);
    return undefined;
  };

  return (
    <section className="panel space-y-4 p-5 sm:p-6">
      <div>
        <div className="eyebrow">Backup</div>
        <p className="mt-1 text-sm text-m3-muted">
          One file with your whole setup: settings, which channels are on, My channels, plugins, IPTV sources and stream profiles.
          Use it to move SurfArr to another machine or to get back after a rebuild.
        </p>
        <p className="mt-1.5 text-xs text-m3-muted">
          The file holds your IPTV playlist addresses, which usually have your provider login in them. Keep it like a password.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => exporter.mutate(undefined, { onSuccess: download })}>
          {exporter.isPending ? 'Making the backup…' : 'Download backup'}
        </button>
        <button type="button" className="btn-ghost" disabled={busy} onClick={() => picker.current && picker.current.click()}>
          Restore from a file…
        </button>
        <input ref={picker} type="file" accept=".json,application/json" className="hidden" onChange={pick} />
      </div>
      {exporter.isError && <p className="text-sm text-m3-error">{errorText(exporter.error)}</p>}

      {chosen?.error && <p className="text-sm text-m3-error">{chosen.name}: {chosen.error}</p>}
      {chosen?.backup && !restorer.isSuccess && (
        <div className="space-y-3 rounded-m3-sm border border-m3-border bg-m3-bg/40 p-3.5">
          <div className="truncate font-mono text-xs text-m3-text">{chosen.name}</div>
          <ul className="space-y-1 text-sm text-m3-muted">
            {chosen.lines.map((line) => <li key={line}>{line}</li>)}
          </ul>
          <p className="text-xs text-m3-muted">
            Restoring puts these settings and files in place over the ones here. Plugins and channels this install has that the backup doesn't are kept.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary" disabled={busy} onClick={() => restorer.mutate(chosen.backup)}>
              {restorer.isPending ? 'Restoring…' : 'Restore this backup'}
            </button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={clear}>Cancel</button>
          </div>
          {restorer.isError && <p className="text-sm text-m3-error">{errorText(restorer.error)}</p>}
        </div>
      )}
      {restorer.isSuccess && <p className="text-sm text-m3-muted">{restoredText(restorer.data)}</p>}
    </section>
  );
}
