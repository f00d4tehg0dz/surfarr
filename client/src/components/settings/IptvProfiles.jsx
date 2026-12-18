import { useState } from 'react';
import { useSaveIptvProfile, useDeleteIptvProfile } from '../../hooks/useIptv';
import { EMPTY_PROFILE, profileToForm, formToProfile } from './iptvForm';

// Stream profiles: how an IPTV channel is fetched and handed on. Three come
// built in; add your own for a provider that wants certain headers, or for
// streams that only look right converted.

const MODE_TEXT = {
  ffmpeg: 'FFmpeg: pass through, convert only when needed',
  proxy: 'Proxy: hand MPEG-TS straight on, no FFmpeg',
  transcode: 'Transcode: always convert to H.264 + AAC',
};

function summary(p) {
  const bits = [];
  if (p.userAgent) bits.push('own User-Agent');
  if (p.referer || (p.headers && Object.keys(p.headers).length)) bits.push('own headers');
  if (p.resolution) bits.push(p.resolution === 'source' ? 'source size' : p.resolution);
  if (p.videoBitrate) bits.push(`${p.videoBitrate} kbit/s`);
  if (p.deinterlace) bits.push('deinterlaced');
  if (p.analyze === 'fast') bits.push('quick start');
  if (p.analyze === 'long') bits.push('long look');
  return bits.join(' · ');
}

export default function IptvProfiles({ profiles }) {
  const saver = useSaveIptvProfile();
  const remover = useDeleteIptvProfile();
  const [editing, setEditing] = useState(null); // null = closed, '' = a new one, else the id
  const [form, setForm] = useState(EMPTY_PROFILE);
  const [formError, setFormError] = useState('');
  const [confirm, setConfirm] = useState(null);

  const set = (name, value) => setForm((f) => ({ ...f, [name]: value }));
  const converts = form.mode !== 'proxy';

  function open(profile) {
    saver.reset();
    setFormError('');
    setConfirm(null);
    setEditing(profile ? profile.id : '');
    setForm(profile ? profileToForm(profile) : EMPTY_PROFILE);
  }

  function save() {
    let profile;
    try {
      profile = formToProfile(form);
    } catch (e) {
      setFormError(e.message);
      return;
    }
    if (!profile.name) {
      setFormError('Give the profile a name.');
      return;
    }
    setFormError('');
    saver.mutate({ id: editing || undefined, profile }, { onSuccess: () => setEditing(null) });
  }

  return (
    <div className="panel space-y-4 p-5 sm:p-6">
      <div>
        <h2 className="eyebrow">Stream profiles</h2>
        <p className="mt-1.5 text-sm text-m3-textSecondary">
          How a channel is fetched and handed on. Set one for a whole source when you add or edit it, or per channel in its Channels list.
        </p>
      </div>

      <ul className="space-y-2">
        {profiles.map((p) => (
          <li key={p.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 rounded-m3-sm border border-m3-border bg-m3-bg/40 p-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-display text-sm font-bold text-m3-text">{p.name}</span>
                {p.builtIn && <span className="badge-offline">Built in</span>}
              </div>
              <div className="mt-0.5 text-xs text-m3-textSecondary">{p.builtIn ? p.description : [MODE_TEXT[p.mode], summary(p)].filter(Boolean).join(' · ')}</div>
            </div>
            {!p.builtIn && (
              <div className="flex shrink-0 gap-1">
                <button type="button" className="btn-ghost" disabled={saver.isPending || remover.isPending} onClick={() => open(p)}>Edit</button>
                {confirm === p.id ? (
                  <button type="button" className="btn-danger !px-3 !py-1.5" disabled={remover.isPending} onClick={() => { setConfirm(null); if (editing === p.id) setEditing(null); remover.mutate(p.id); }}>Remove it?</button>
                ) : (
                  <button type="button" className="btn-ghost hover:!text-m3-error" disabled={remover.isPending} onClick={() => setConfirm(p.id)}>Remove</button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {remover.error && <p className="text-sm text-m3-error">{remover.error.message}</p>}

      {editing === null ? (
        <button type="button" className="btn-secondary" onClick={() => open(null)}>Add a profile</button>
      ) : (
        <div className="space-y-4 rounded-m3-sm border border-m3-border bg-m3-bg/40 p-4">
          <h3 className="font-display text-sm font-bold text-m3-text">{editing ? 'Edit profile' : 'New profile'}</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="prof-name">Name</label>
              <input id="prof-name" className="input" type="text" maxLength={60} placeholder="My provider" value={form.name} onChange={(e) => set('name', e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="prof-mode">How the stream is handed on</label>
              <select id="prof-mode" className="input" value={form.mode} onChange={(e) => set('mode', e.target.value)}>
                {Object.entries(MODE_TEXT).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
              </select>
            </div>
          </div>
          {form.mode === 'proxy' && (
            <p className="-mt-2 text-xs text-m3-muted">
              Proxy is for Plex, Jellyfin and Emby and for plain MPEG-TS addresses. HLS addresses and the dashboard player still go through FFmpeg, with the settings below.
            </p>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="prof-ua">User-Agent (optional)</label>
              <input id="prof-ua" className="input font-mono text-sm" type="text" spellCheck={false} placeholder="VLC/3.0.20 LibVLC/3.0.20" value={form.userAgent} onChange={(e) => set('userAgent', e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="prof-ref">Referer (optional)</label>
              <input id="prof-ref" className="input font-mono text-sm" type="text" spellCheck={false} placeholder="https://example.com/" value={form.referer} onChange={(e) => set('referer', e.target.value)} />
            </div>
          </div>
          <div>
            <label className="label" htmlFor="prof-headers">Other request headers (optional, one per line)</label>
            <textarea id="prof-headers" className="input font-mono text-sm" rows={2} spellCheck={false} placeholder="Origin: https://example.com" value={form.headers} onChange={(e) => set('headers', e.target.value)} />
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="label" htmlFor="prof-res">Picture size when converting</label>
              <select id="prof-res" className="input" value={form.resolution} onChange={(e) => set('resolution', e.target.value)}>
                <option value="">The server's setting</option>
                <option value="source">Same as the source</option>
                <option value="480p">480p</option>
                <option value="720p">720p</option>
                <option value="1080p">1080p</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="prof-vb">Video bitrate (kbit/s)</label>
              <input id="prof-vb" className="input" type="number" min={200} max={50000} placeholder="Automatic" value={form.videoBitrate} onChange={(e) => set('videoBitrate', e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="prof-ab">Audio bitrate (kbit/s)</label>
              <input id="prof-ab" className="input" type="number" min={32} max={640} placeholder="128" value={form.audioBitrate} onChange={(e) => set('audioBitrate', e.target.value)} />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="prof-analyze">Looking at the stream before it starts</label>
              <select id="prof-analyze" className="input" value={form.analyze} onChange={(e) => set('analyze', e.target.value)}>
                <option value="">Normal</option>
                <option value="fast">Short: starts sooner</option>
                <option value="long">Long: for sound or picture that turns up late</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="prof-timeout">Give up on a silent provider after (seconds)</label>
              <input id="prof-timeout" className="input" type="number" min={3} max={120} placeholder="15" value={form.timeoutSeconds} onChange={(e) => set('timeoutSeconds', e.target.value)} />
            </div>
          </div>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm text-m3-text">
              <input type="checkbox" className="h-4 w-4 accent-[var(--marigold)]" checked={form.deinterlace} onChange={(e) => set('deinterlace', e.target.checked)} />
              Deinterlace when converting (antenna tuners, satellite and cable feeds)
            </label>
            <label className="flex items-center gap-2 text-sm text-m3-text">
              <input type="checkbox" className="h-4 w-4 accent-[var(--marigold)]" checked={form.reconnect} onChange={(e) => set('reconnect', e.target.checked)} />
              Let FFmpeg reconnect by itself when the provider drops the connection
            </label>
          </div>
          {converts && form.mode === 'ffmpeg' && (
            <p className="text-xs text-m3-muted">Size, bitrate and deinterlacing only apply when a stream has to be converted. Pick Transcode to always convert.</p>
          )}

          {(formError || saver.error) && <p className="text-sm text-m3-error">{formError || saver.error.message}</p>}
          <div className="flex gap-2">
            <button type="button" className="btn-primary" disabled={saver.isPending} onClick={save}>{saver.isPending ? 'Saving...' : editing ? 'Save profile' : 'Add profile'}</button>
            <button type="button" className="btn-ghost" disabled={saver.isPending} onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
