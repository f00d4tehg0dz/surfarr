import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useIptvSources, useIptvPreview, useSaveIptvSource, useDeleteIptvSource, useRefreshIptv } from '../../hooks/useIptv';
import LoadingSpinner from '../shared/LoadingSpinner';
import { EMPTY_FORM, formToConfig, configToForm, chosenKeys, filterChannels, buildSaveConfig, howText } from './iptvForm';
import IptvChannels from './IptvChannels';
import IptvProfiles from './IptvProfiles';

// Settings → IPTV. Point SurfArr at an M3U playlist (type the address, or
// paste the same JSON you could drop in the plugins folder), look at what is
// in it, tick the channels you want and add them to the lineup.

const EXAMPLE_JSON = `{
  "name": "Italian TV",
  "iptv": "https://example.com/italy.m3u",
  "epg": "https://example.com/italy.xml.gz",
  "channelNumberStart": 1000
}`;
const PAGE = 200; // rows drawn at a time; playlists run to thousands

function ago(iso) {
  if (!iso) return 'never';
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
  return `${Math.round(mins / 1440)} days ago`;
}

// Playlist addresses carry the provider login, in the query or in the path
// itself (…/iptv/<user>/<token>/Channels): show the host and nothing more
function shortAddress(value) {
  try {
    return new URL(value).host;
  } catch {
    return value;
  }
}

const count = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function Logo({ src }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) return <span className="h-8 w-8 shrink-0 rounded-md border border-m3-border bg-m3-bg/60" aria-hidden="true" />;
  return (
    <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)}
      className="h-8 w-8 shrink-0 rounded-md border border-m3-border bg-black/30 object-contain" />
  );
}

function SourceRow({ source, busy, profileName, onEdit, onChannels, onRefresh, onToggle, onRemove, confirming, onAskRemove }) {
  const range = source.firstNumber !== null ? (source.firstNumber === source.lastNumber ? ` · ${source.firstNumber}` : ` · ${source.firstNumber}–${source.lastNumber}`) : '';
  return (
    <li className="rounded-m3-sm border border-m3-border bg-m3-bg/40 p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="truncate font-display text-base font-bold text-m3-text">{source.name}</span>
            {!source.enabled && <span className="badge-offline">Off</span>}
          </div>
          <div className="mt-0.5 truncate font-mono text-[11px] text-m3-muted">{shortAddress(source.config.iptv)}</div>
          <div className="mt-1.5 text-xs text-m3-textSecondary">
            {source.enabled ? (
              <>
                {count(source.channels, 'channel')}{range}
                {' · '}{source.chosen ? 'your picks' : 'whole playlist'}
                {' · '}{source.hasGuide ? `guide for ${source.guideChannels} of ${source.channels}` : 'no guide'}
                {profileName ? ` · ${profileName} profile` : ''}
                {' · read '}{ago(source.fetchedAt)}
              </>
            ) : (
              'Switched off. Its channels are out of the lineup.'
            )}
          </div>
          {source.error && (
            <div className="mt-1.5 text-xs text-m3-error">
              Couldn't read it last time: {source.error}.{source.channels > 0 ? ' The channels from before stay in the lineup.' : ''}
            </div>
          )}
          {source.enabled && source.guideError && (
            <div className="mt-1.5 text-xs text-m3-error">The guide could not be read: {source.guideError}.</div>
          )}
          {source.enabled && source.hasGuide && !source.guideError && source.channels > 0 && source.guideChannels < source.channels && (
            <div className="mt-1.5 text-xs text-m3-muted">
              {count(source.channels - source.guideChannels, 'channel')} found nothing in the guide. Open Channels to pick their guide channel by hand.
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {source.enabled && <button type="button" className="btn-ghost" disabled={busy} onClick={onRefresh}>Refresh</button>}
          {source.enabled && <button type="button" className="btn-ghost" disabled={busy} onClick={onChannels}>Channels</button>}
          <button type="button" className="btn-ghost" disabled={busy} onClick={onEdit}>Edit</button>
          <button type="button" className="btn-ghost" disabled={busy} onClick={onToggle}>{source.enabled ? 'Turn off' : 'Turn on'}</button>
          {confirming ? (
            <button type="button" className="btn-danger !px-3 !py-1.5" disabled={busy} onClick={onRemove}>Remove {count(source.channels, 'channel')}?</button>
          ) : (
            <button type="button" className="btn-ghost hover:!text-m3-error" disabled={busy} onClick={onAskRemove}>Remove</button>
          )}
        </div>
      </div>
    </li>
  );
}

// The channels of a playlist that was just read, to tick and add
export function ChannelPicker({ preview, selected, maxChannels, editing, saving, reading, saveError, onToggle, onSetMany, onUseGuide, onSave }) {
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState(null); // null = every group
  const [shown, setShown] = useState(PAGE);

  const filtered = useMemo(() => filterChannels(preview.channels, search, group), [preview, search, group]);
  const filteredSelected = useMemo(() => filtered.reduce((n, c) => n + (selected.has(c.key) ? 1 : 0), 0), [filtered, selected]);
  const setFiltered = (on) => onSetMany(filtered.map((c) => c.key), on);
  const tooMany = selected.size > maxChannels;

  return (
    <div className="panel space-y-4 p-5 sm:p-6">
      <div>
        <h2 className="eyebrow">Pick channels</h2>
        <p className="mt-1.5 text-sm text-m3-textSecondary">
          {preview.config.name} has {count(preview.total, 'channel')} in {count(preview.groups.length, 'group')}.
          {preview.guide?.ok && ` The guide covers ${preview.guide.channels.toLocaleString()} of them.`}
          {preview.guide?.ok && preview.guide.channels < preview.total && ' For the rest you can pick a guide channel by hand once the source is added (its Channels list).'}
        </p>
        {preview.guide?.ok && preview.guide.error && (
          <p className="mt-1 text-sm text-m3-error">One of the guides could not be read ({preview.guide.error}).</p>
        )}
        {preview.guide && !preview.guide.ok && (
          <p className="mt-1 text-sm text-m3-error">The guide could not be read ({preview.guide.error}). You can still add the channels.</p>
        )}
        {preview.suggestedEpg && (
          <p className="mt-1 text-sm text-m3-textSecondary">
            This playlist names its own guide.{' '}
            <button type="button" className="font-medium text-m3-primary hover:underline" disabled={reading} onClick={onUseGuide}>Use it</button>
          </p>
        )}
        {preview.truncated && (
          <p className="mt-1 text-sm text-m3-muted">
            Only the first {preview.channels.length.toLocaleString()} are listed here. For the rest, trim the playlist at your provider.
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <input className="input min-w-[12rem] flex-1" type="search" placeholder="Search by name or tvg-id" aria-label="Search channels"
          value={search} onChange={(e) => { setSearch(e.target.value); setShown(PAGE); }} />
        <select className="input w-auto max-w-full sm:max-w-[16rem]" aria-label="Group"
          value={group === null ? -1 : preview.groups.findIndex((g) => g.name === group)}
          onChange={(e) => { const i = Number(e.target.value); setGroup(i < 0 ? null : preview.groups[i].name); setShown(PAGE); }}>
          <option value={-1}>All groups ({preview.channels.length.toLocaleString()})</option>
          {preview.groups.map((g, i) => (
            <option key={g.name} value={i}>{g.name || 'No group'} ({g.count.toLocaleString()})</option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-m3-muted">
        <span>
          {search || group !== null ? `${count(filtered.length, 'match')}, ${filteredSelected.toLocaleString()} ticked` : `${selected.size.toLocaleString()} of ${preview.channels.length.toLocaleString()} ticked`}
        </span>
        <span className="flex gap-1">
          <button type="button" className="btn-ghost !py-1" disabled={!filtered.length || filteredSelected === filtered.length} onClick={() => setFiltered(true)}>
            Tick {search || group !== null ? `these ${filtered.length.toLocaleString()}` : 'all'}
          </button>
          <button type="button" className="btn-ghost !py-1" disabled={!filteredSelected} onClick={() => setFiltered(false)}>
            Untick {search || group !== null ? 'these' : 'all'}
          </button>
        </span>
      </div>

      <ul className="max-h-[28rem] divide-y divide-m3-border overflow-y-auto rounded-m3-sm border border-m3-border bg-m3-bg/40">
        {filtered.slice(0, shown).map((c) => (
          <li key={c.key}>
            <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-m3-surfaceContainer/60">
              <input type="checkbox" className="h-4 w-4 shrink-0 accent-[var(--marigold)]" checked={selected.has(c.key)} onChange={() => onToggle(c.key)} />
              <Logo src={c.logo} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-m3-text">{c.name}</span>
                <span className="block truncate text-[11px] text-m3-muted">
                  {[c.group, c.tvgId, c.chno !== null ? `no. ${c.chno}` : ''].filter(Boolean).join(' · ') || 'No group'}
                </span>
              </span>
              {c.streams > 1 && <span className="badge-offline shrink-0" title="Extra addresses for the same channel, used when the first one fails">{c.streams - 1} backup{c.streams > 2 ? 's' : ''}</span>}
              {c.hasGuide && <span className="badge-online shrink-0" title={howText(c.guideHow)}>Guide</span>}
            </label>
          </li>
        ))}
        {filtered.length === 0 && <li className="px-3 py-6 text-center text-sm text-m3-muted">No channels match.</li>}
        {filtered.length > shown && (
          <li className="px-3 py-2 text-center">
            <button type="button" className="btn-ghost" onClick={() => setShown((n) => n + PAGE)}>
              Show more ({(filtered.length - shown).toLocaleString()} left)
            </button>
          </li>
        )}
      </ul>

      {tooMany && (
        <p className="text-sm text-m3-error">
          A playlist can add {maxChannels.toLocaleString()} channels at most, so only the first {maxChannels.toLocaleString()} of your {selected.size.toLocaleString()} would
          be added. Media servers get slow with thousands of channels. To raise the limit set IPTV_MAX_CHANNELS on the server.
        </p>
      )}
      {!tooMany && !preview.truncated && selected.size === preview.total && (
        <p className="text-xs text-m3-muted">Everything is ticked, so channels the playlist adds later join your lineup too.</p>
      )}
      {saveError && <p className="text-sm text-m3-error">{saveError.message}</p>}

      <button type="button" className="btn-primary w-full" disabled={selected.size === 0 || saving || reading} onClick={onSave}>
        {saving
          ? 'Adding to your lineup...'
          : selected.size === 0
            ? 'Tick the channels you want'
            : editing
              ? `Save ${editing.name} with ${count(Math.min(selected.size, maxChannels), 'channel')}`
              : `Add ${count(Math.min(selected.size, maxChannels), 'channel')} to my lineup`}
      </button>
    </div>
  );
}

export default function IptvPanel() {
  const { data, isLoading, error: loadError } = useIptvSources();
  const previewer = useIptvPreview();
  const saver = useSaveIptvSource();
  const remover = useDeleteIptvSource();
  const refresher = useRefreshIptv();

  const [editingId, setEditingId] = useState(null); // source being edited; null = adding a new one
  const [editInclude, setEditInclude] = useState(null); // its current picks
  const [mode, setMode] = useState('form'); // 'form' | 'json'
  const [form, setForm] = useState(EMPTY_FORM);
  const [jsonText, setJsonText] = useState('');
  const [inputError, setInputError] = useState('');
  const [preview, setPreview] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const [previewKey, setPreviewKey] = useState(0); // a fresh picker (search, group) for each read
  const [notice, setNotice] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  const [channelsOf, setChannelsOf] = useState(null); // source whose channel list is open

  const sources = data?.sources || [];
  const profiles = data?.profiles || [];
  const listed = sources.find((s) => s.id === channelsOf) || null;
  const maxChannels = data?.maxChannels || preview?.maxChannels || 500;
  const busy = saver.isPending || remover.isPending || refresher.isPending;
  const editing = sources.find((s) => s.id === editingId) || null;
  // A new source starts at the next free thousand; an existing one keeps what it has
  const fallbackStart = editingId ? undefined : data?.nextStart;

  function resetEditor() {
    setEditingId(null);
    setEditInclude(null);
    setMode('form');
    setForm(EMPTY_FORM);
    setJsonText('');
    setInputError('');
    setPreview(null);
    setSelected(new Set());
    previewer.reset();
    saver.reset();
  }

  // Changing what is read means the channel list below is no longer that list
  function dropPreview() {
    if (preview) setPreview(null);
    previewer.reset();
    saver.reset();
  }

  function setField(name, value) {
    setForm((f) => ({ ...f, [name]: value }));
    if (name === 'iptv' || name === 'epg') dropPreview();
  }

  function switchMode(next) {
    if (next === mode) return;
    setInputError('');
    if (next === 'json') {
      // Carry over what was typed so far
      if (form.iptv.trim()) {
        const cfg = formToConfig(form, fallbackStart);
        if (editInclude) cfg.include = editInclude;
        setJsonText(JSON.stringify(cfg, null, 2));
      }
    } else {
      try {
        const parsed = JSON.parse(jsonText);
        if (parsed && typeof parsed === 'object') {
          setForm(configToForm(parsed));
          setEditInclude(Array.isArray(parsed.include) ? parsed.include : null);
        }
      } catch { /* leave the form as it was */ }
    }
    setMode(next);
    dropPreview();
  }

  function runPreview(config, tickAllWhenNoPicks) {
    setNotice(null);
    saver.reset();
    previewer.mutate(config, {
      onSuccess: (p) => {
        const picks = chosenKeys(p.channels, p.config.include);
        setPreview(p);
        setSelected(picks || (tickAllWhenNoPicks ? new Set(p.channels.map((c) => c.key)) : new Set()));
        setPreviewKey((k) => k + 1);
      },
      onError: () => setPreview(null),
    });
  }

  function loadChannels() {
    setInputError('');
    if (mode === 'json') {
      let config;
      try {
        config = JSON.parse(jsonText);
      } catch (e) {
        setInputError(`That isn't valid JSON (${e.message}).`);
        return;
      }
      // JSON with no "include" means the whole playlist, so tick everything
      runPreview(config, true);
      return;
    }
    if (!form.iptv.trim()) {
      setInputError('Enter the address of an M3U playlist.');
      return;
    }
    const config = formToConfig(form, fallbackStart);
    if (editInclude) config.include = editInclude;
    runPreview(config, !!editingId);
  }

  function startEdit(source) {
    setNotice(null);
    setConfirmRemove(null);
    setEditingId(source.id);
    setEditInclude(Array.isArray(source.config.include) ? source.config.include : null);
    setMode('form');
    setForm(configToForm(source.config));
    setJsonText(JSON.stringify(source.config, null, 2));
    setInputError('');
    runPreview(source.config, true);
  }

  function applySuggestedGuide() {
    // A playlist may name several guides: take them all
    const all = preview.suggestedEpgs?.length ? preview.suggestedEpgs : [preview.suggestedEpg];
    const epg = all.length === 1 ? all[0] : all;
    if (mode === 'json') {
      try {
        setJsonText(JSON.stringify({ ...JSON.parse(jsonText), epg }, null, 2));
      } catch { /* the text was valid a moment ago */ }
    } else {
      setForm((f) => ({ ...f, epg: all.join('\n') }));
    }
    // Read again with the guide, keeping the ticks made so far
    runPreview({ ...preview.config, epg, include: selected.size ? [...selected] : undefined }, false);
  }

  function toggle(key) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function setMany(keys, on) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const key of keys) {
        if (on) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }

  function save() {
    const config = buildSaveConfig({ mode, form, preview, selected, editing, nextStart: fallbackStart });
    const name = config.name;
    const wasEditing = !!editingId;
    saver.mutate(
      { id: editingId || undefined, config },
      {
        onSuccess: (r) => {
          const saved = r.sources?.find((s) => s.id === r.id);
          resetEditor();
          setNotice({
            pending: r.pending,
            error: saved?.error || null,
            text: r.pending
              ? `Saved ${name}. A sync is running, so its channels will show up as soon as that finishes.`
              : `${wasEditing ? 'Updated' : 'Added'} ${name}: ${count(saved?.channels ?? 0, 'channel')} in your lineup${saved?.firstNumber ? `, starting at ${saved.firstNumber}` : ''}.`,
          });
        },
      }
    );
  }

  if (isLoading) {
    return (
      <div className="flex h-40 items-center justify-center">
        <LoadingSpinner text="Loading IPTV sources..." />
      </div>
    );
  }
  if (loadError) {
    return (
      <div className="panel space-y-2 p-5 sm:p-6">
        <h2 className="eyebrow">IPTV</h2>
        <p className="text-sm text-m3-error">{loadError.message}</p>
        <p className="text-sm text-m3-muted">IPTV sources are only shown to an admin, because a playlist address usually has your provider login in it.</p>
      </div>
    );
  }

  const actionError = saver.error || remover.error || refresher.error;

  return (
    <div className="space-y-6">
      {notice && (
        <div className={`rounded-m3-sm border p-3 text-sm ${notice.error ? 'border-m3-error/30 bg-m3-errorContainer/10' : 'border-m3-success/30 bg-m3-successContainer/10'}`} role="status">
          <span className="text-m3-text">{notice.text}</span>
          {notice.error && <span className="text-m3-error"> The playlist could not be read: {notice.error}.</span>}
          {!notice.pending && !notice.error && <> <Link to="/" className="font-medium text-m3-primary hover:underline">See the lineup</Link></>}
        </div>
      )}

      {/* What is set up */}
      <div className="panel space-y-3 p-5 sm:p-6">
        <h2 className="eyebrow">Your IPTV sources</h2>
        {sources.length === 0 ? (
          <p className="text-sm text-m3-muted">
            None yet. Add an M3U playlist below and its channels join your lineup next to the SurfArr ones: same tuner,
            same M3U, same guide in Plex, Jellyfin and Emby.
          </p>
        ) : (
          <>
            <ul className="space-y-2">
              {sources.map((s) => (
                <SourceRow
                  key={s.id}
                  source={s}
                  busy={busy}
                  confirming={confirmRemove === s.id}
                  profileName={s.profile && s.profile !== 'ffmpeg' ? profiles.find((p) => p.id === s.profile)?.name : ''}
                  onAskRemove={() => setConfirmRemove(s.id)}
                  onEdit={() => { setChannelsOf(null); startEdit(s); }}
                  onChannels={() => { setNotice(null); setConfirmRemove(null); saver.reset(); setChannelsOf(channelsOf === s.id ? null : s.id); }}
                  onRefresh={() => { setNotice(null); setConfirmRemove(null); refresher.mutate(s.id); }}
                  onToggle={() => { setNotice(null); setConfirmRemove(null); saver.mutate({ id: s.id, config: { ...s.config, enabled: !s.enabled } }); }}
                  onRemove={() => { setNotice(null); setConfirmRemove(null); if (editingId === s.id) resetEditor(); if (channelsOf === s.id) setChannelsOf(null); remover.mutate(s.id); }}
                />
              ))}
            </ul>
            <p className="text-xs text-m3-muted">
              Playlists are read again on every sync and every few hours. A channel keeps its number once it has one.
            </p>
          </>
        )}
        {busy && !preview && !listed && <LoadingSpinner size="sm" text="Working..." />}
        {actionError && !preview && !listed && <p className="text-sm text-m3-error">{actionError.message}</p>}
      </div>

      {listed && (
        <IptvChannels
          key={listed.id}
          source={listed}
          profiles={profiles}
          saving={saver.isPending}
          saveError={saver.error}
          onClose={() => setChannelsOf(null)}
          onSave={(config, done) => {
            setNotice(null);
            saver.mutate({ id: listed.id, config }, {
              onSuccess: (r) => {
                done();
                const saved = r.sources?.find((s) => s.id === r.id);
                setNotice({ pending: r.pending, error: saved?.error || null, text: r.pending
                  ? `Saved ${listed.name}. A sync is running, so the changes show up as soon as that finishes.`
                  : `Saved ${listed.name}: the guide now covers ${saved?.guideChannels ?? 0} of ${count(saved?.channels ?? 0, 'channel')}.` });
              },
            });
          }}
        />
      )}

      {/* Add or edit */}
      <div className="panel space-y-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="eyebrow">{editing ? `Edit ${editing.name}` : 'Add a playlist'}</h2>
          <div className="flex gap-2" role="tablist" aria-label="How to enter the playlist">
            <button type="button" role="tab" aria-selected={mode === 'form'} className={`chip ${mode === 'form' ? 'chip-active' : ''}`} onClick={() => switchMode('form')}>Address</button>
            <button type="button" role="tab" aria-selected={mode === 'json'} className={`chip ${mode === 'json' ? 'chip-active' : ''}`} onClick={() => switchMode('json')}>JSON</button>
          </div>
        </div>

        {mode === 'form' ? (
          <div className="space-y-4">
            <div>
              <label className="label" htmlFor="iptv-url">M3U playlist address</label>
              <input id="iptv-url" className="input font-mono" type="url" inputMode="url" spellCheck={false} autoComplete="off"
                placeholder="https://example.com/playlist.m3u" value={form.iptv} onChange={(e) => setField('iptv', e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="iptv-epg">Guide addresses (XMLTV, optional, one per line)</label>
              <textarea id="iptv-epg" className="input font-mono" rows={2} spellCheck={false} autoComplete="off"
                placeholder="https://example.com/guide.xml.gz" value={form.epg} onChange={(e) => setField('epg', e.target.value)} />
              <p className="mt-1.5 text-xs text-m3-muted">
                Plain or gzipped XMLTV, any size. A channel finds itself by tvg-id, then by name; with several guides the first that has it wins.
                Without a guide the channels still work; the TV guide just shows the channel name.
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="iptv-name">Name</label>
                <input id="iptv-name" className="input" type="text" maxLength={80} placeholder="Italian TV" value={form.name} onChange={(e) => setField('name', e.target.value)} />
              </div>
              <div>
                <label className="label" htmlFor="iptv-group">Group (optional)</label>
                <input id="iptv-group" className="input" type="text" maxLength={60} placeholder="Use the playlist's groups" value={form.group} onChange={(e) => setField('group', e.target.value)} />
              </div>
            </div>
            <div>
              <label className="label" htmlFor="iptv-remove">Take out of channel names (optional)</label>
              <input id="iptv-remove" className="input" type="text" maxLength={400} placeholder="USA, HD" value={form.removeFromNames} onChange={(e) => setField('removeFromNames', e.target.value)} />
              <p className="mt-1.5 text-xs text-m3-muted">
                Words to take off the front or the end of every channel's name, comma separated: with <code className="font-mono">USA</code>,
                “USA- FXX” and “USA | ESPN” become “FXX” and “ESPN”. Rename single channels in Channels, once the source is added.
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="iptv-numbering">Channel numbers</label>
                <select id="iptv-numbering" className="input" value={form.numbering} onChange={(e) => setField('numbering', e.target.value)}>
                  <option value="start">Count up from a number</option>
                  <option value="offset">The playlist's numbers, plus an offset</option>
                  <option value="keep">The playlist's numbers as they are</option>
                </select>
              </div>
              {form.numbering === 'offset' ? (
                <div>
                  <label className="label" htmlFor="iptv-offset">Offset</label>
                  <input id="iptv-offset" className="input" type="number" placeholder="1000" value={form.numberOffset} onChange={(e) => setField('numberOffset', e.target.value)} />
                </div>
              ) : (
                <div>
                  <label className="label" htmlFor="iptv-start">{form.numbering === 'keep' ? 'For channels without a number, start at' : 'Start at'}</label>
                  <input id="iptv-start" className="input" type="number" min={1} placeholder={String(fallbackStart || 1000)} value={form.channelNumberStart} onChange={(e) => setField('channelNumberStart', e.target.value)} />
                </div>
              )}
            </div>
            <p className="-mt-2 text-xs text-m3-muted">
              Give each playlist its own range (1000s, 2000s…) so it can't land on a SurfArr channel or a plugin.
            </p>
            <div>
              <label className="label" htmlFor="iptv-profile">Stream profile</label>
              <select id="iptv-profile" className="input" value={form.profile || 'ffmpeg'} onChange={(e) => setField('profile', e.target.value)}>
                {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === 'ffmpeg' ? ' (default)' : ''}</option>)}
              </select>
              <p className="mt-1.5 text-xs text-m3-muted">How this source's channels are fetched and handed on. Single channels can have their own (Channels, once it is added).</p>
            </div>
          </div>
        ) : (
          <div>
            <label className="label" htmlFor="iptv-json">Source as JSON</label>
            <textarea id="iptv-json" className="input font-mono text-sm" rows={9} spellCheck={false} placeholder={EXAMPLE_JSON}
              value={jsonText} onChange={(e) => { setJsonText(e.target.value); dropPreview(); }} />
            <p className="mt-1.5 text-xs text-m3-muted">
              The same thing you could save as a <code className="font-mono">.json</code> file in the plugins folder. Keys:{' '}
              <code className="font-mono">name</code>, <code className="font-mono">iptv</code>, <code className="font-mono">epg</code>,{' '}
              <code className="font-mono">channelNumberStart</code>, <code className="font-mono">numberOffset</code>,{' '}
              <code className="font-mono">keepNumbers</code>, <code className="font-mono">group</code>, <code className="font-mono">include</code>,{' '}
              <code className="font-mono">epgMap</code>, <code className="font-mono">profile</code>, <code className="font-mono">profiles</code>,{' '}
              <code className="font-mono">removeFromNames</code>, <code className="font-mono">names</code>.{' '}
              <code className="font-mono">epg</code> may be a list.
            </p>
          </div>
        )}

        {inputError && <p className="text-sm text-m3-error">{inputError}</p>}
        {previewer.error && <p className="text-sm text-m3-error">{previewer.error.message}</p>}

        <div className="flex flex-wrap gap-2">
          <button type="button" className={preview ? 'btn-secondary' : 'btn-primary'} disabled={previewer.isPending || busy} onClick={loadChannels}>
            {previewer.isPending ? 'Reading the playlist...' : preview ? 'Read it again' : 'Load channels'}
          </button>
          {(editing || preview || form.iptv || jsonText) && (
            <button type="button" className="btn-ghost" disabled={previewer.isPending || busy} onClick={resetEditor}>{editing ? 'Cancel' : 'Clear'}</button>
          )}
        </div>
      </div>

      {preview && (
        <ChannelPicker
          key={previewKey}
          preview={preview}
          selected={selected}
          maxChannels={maxChannels}
          editing={editing}
          saving={saver.isPending}
          reading={previewer.isPending}
          saveError={saver.error}
          onToggle={toggle}
          onSetMany={setMany}
          onUseGuide={applySuggestedGuide}
          onSave={save}
        />
      )}

      <IptvProfiles profiles={profiles} />
    </div>
  );
}
