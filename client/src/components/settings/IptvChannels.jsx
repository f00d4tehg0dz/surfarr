import { useEffect, useMemo, useState } from 'react';
import { useIptvChannels, searchIptvGuide } from '../../hooks/useIptv';
import LoadingSpinner from '../shared/LoadingSpinner';
import { searchHint, applyChannelEdits, filterSourceChannels, howText } from './iptvForm';

// One source's channels: which guide channel each one found, with a way to
// pick another by hand, and the stream profile each one uses.
//
// Nothing is saved until "Save changes": that reads the playlist and its
// guides again, which for a big guide takes a little while, so the edits are
// collected and sent together.

const PAGE = 100;

// The search box that picks a guide channel for one playlist channel
function GuidePicker({ sourceId, channel, onPick, onClose }) {
  const [q, setQ] = useState(() => searchHint(channel.name));
  const [results, setResults] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => {
      searchIptvGuide(sourceId, q)
        .then((list) => { if (!stale) { setResults(list); setError(''); } })
        .catch((e) => { if (!stale) setError(e.message); });
    }, 250);
    return () => { stale = true; clearTimeout(timer); };
  }, [sourceId, q]);

  return (
    <div className="mt-2 space-y-2 rounded-m3-sm border border-m3-border bg-m3-bg/60 p-3">
      <div className="flex flex-wrap gap-2">
        <input className="input min-w-[10rem] flex-1" type="search" autoFocus aria-label={`Search the guide for ${channel.name}`}
          placeholder="Search the guide's channels" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="button" className="btn-ghost" onClick={onClose}>Close</button>
      </div>
      {error && <p className="text-sm text-m3-error">{error}</p>}
      <ul className="max-h-56 divide-y divide-m3-border overflow-y-auto rounded-m3-sm border border-m3-border">
        {(results || []).map((g) => (
          <li key={g.id}>
            <button type="button" className="flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-left hover:bg-m3-surfaceContainer/60" onClick={() => onPick(g.id, g.name)}>
              <span className="truncate text-sm text-m3-text">{g.name}</span>
              <span className="shrink-0 truncate font-mono text-[11px] text-m3-muted">{g.id}</span>
            </button>
          </li>
        ))}
        {results && results.length === 0 && <li className="px-3 py-3 text-center text-sm text-m3-muted">Nothing in the guide matches. Try fewer words.</li>}
        {!results && !error && <li className="px-3 py-3 text-center text-sm text-m3-muted">Searching…</li>}
      </ul>
      <div className="flex flex-wrap gap-1">
        <button type="button" className="btn-ghost !py-1" onClick={() => onPick('', '')}>No guide for this channel</button>
        <button type="button" className="btn-ghost !py-1" onClick={() => onPick(null, '')}>Find it automatically</button>
      </div>
    </div>
  );
}

export default function IptvChannels({ source, profiles, saving, saveError, onSave, onClose }) {
  const { data, isLoading, error } = useIptvChannels(source.id);
  const [search, setSearch] = useState('');
  const [only, setOnly] = useState('all'); // all | missing
  const [shown, setShown] = useState(PAGE);
  const [open, setOpen] = useState(null); // key of the channel whose picker is open
  const [guideEdits, setGuideEdits] = useState({}); // key → { id, name } (id null = automatic, '' = none)
  const [profileEdits, setProfileEdits] = useState({});

  const channels = data?.channels || [];
  const filtered = useMemo(() => filterSourceChannels(channels, search, only), [channels, search, only]);
  const missing = useMemo(() => channels.filter((c) => !c.guide).length, [channels]);
  const changes = Object.keys(guideEdits).length + Object.keys(profileEdits).length;
  const sourceProfile = profiles.find((p) => p.id === (data?.profile || source.profile)) || profiles[0];

  function pick(key, id, name) {
    setGuideEdits((e) => ({ ...e, [key]: { id, name } }));
    setOpen(null);
  }

  function save() {
    const config = applyChannelEdits(source.config, {
      guide: Object.fromEntries(Object.entries(guideEdits).map(([k, v]) => [k, v.id])),
      profile: profileEdits,
    });
    onSave(config, () => { setGuideEdits({}); setProfileEdits({}); });
  }

  function guideCell(c) {
    const edit = guideEdits[c.key];
    if (edit) {
      if (edit.id === null) return <span className="text-m3-muted">Automatic, after saving</span>;
      if (edit.id === '') return <span className="text-m3-muted">No guide, after saving</span>;
      return <span className="text-m3-text">{edit.name || edit.id} <span className="text-m3-muted">· after saving</span></span>;
    }
    if (c.guide) {
      return (
        <span className="text-m3-text">
          {c.guide.name} <span className="text-m3-muted">· {howText(c.guide.how)}{c.guide.programmes ? '' : ' · nothing scheduled'}</span>
        </span>
      );
    }
    if (c.mapped === '') return <span className="text-m3-muted">Switched off by you</span>;
    if (c.mapped) return <span className="text-m3-error">“{c.mapped}” is not in the guide</span>;
    return <span className="text-m3-muted">{data?.hasGuide ? 'Not found in the guide' : 'This source has no guide'}</span>;
  }

  return (
    <div className="panel space-y-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="eyebrow">Channels of {source.name}</h2>
          <p className="mt-1.5 text-sm text-m3-textSecondary">
            Each channel looks for itself in the guide: by tvg-id, then by name. Pick the guide channel yourself where that misses, and give a
            channel its own stream profile where it needs one.
          </p>
        </div>
        <button type="button" className="btn-ghost" onClick={onClose}>Close</button>
      </div>

      {isLoading && <LoadingSpinner size="sm" text="Loading channels..." />}
      {error && <p className="text-sm text-m3-error">{error.message}</p>}
      {data?.guideError && <p className="text-sm text-m3-error">A guide could not be read: {data.guideError}.</p>}

      {data && (
        <>
          <div className="flex flex-wrap gap-2">
            <input className="input min-w-[12rem] flex-1" type="search" placeholder="Search channels" aria-label="Search channels"
              value={search} onChange={(e) => { setSearch(e.target.value); setShown(PAGE); }} />
            <div className="flex gap-2" role="tablist" aria-label="Which channels">
              <button type="button" role="tab" aria-selected={only === 'all'} className={`chip ${only === 'all' ? 'chip-active' : ''}`} onClick={() => { setOnly('all'); setShown(PAGE); }}>
                All ({channels.length.toLocaleString()})
              </button>
              <button type="button" role="tab" aria-selected={only === 'missing'} className={`chip ${only === 'missing' ? 'chip-active' : ''}`} onClick={() => { setOnly('missing'); setShown(PAGE); }}>
                No guide ({missing.toLocaleString()})
              </button>
            </div>
          </div>

          <ul className="max-h-[34rem] divide-y divide-m3-border overflow-y-auto rounded-m3-sm border border-m3-border bg-m3-bg/40">
            {filtered.slice(0, shown).map((c) => (
              <li key={c.key} className="px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <span className="w-12 shrink-0 font-mono text-xs tabular-nums text-m3-muted">{c.channelNumber}</span>
                  <span className="min-w-0 flex-1 basis-40">
                    <span className="block truncate text-sm font-medium text-m3-text">{c.name}</span>
                    <span className="block truncate text-[11px]">{guideCell(c)}</span>
                  </span>
                  {data.hasGuide && (
                    <button type="button" className="btn-ghost !py-1" aria-expanded={open === c.key} onClick={() => setOpen(open === c.key ? null : c.key)}>
                      {c.guide || guideEdits[c.key]?.id ? 'Change guide' : 'Pick guide'}
                    </button>
                  )}
                  <select className="input w-auto max-w-[11rem] !py-1 text-xs" aria-label={`Stream profile for ${c.name}`}
                    value={profileEdits[c.key] ?? c.profile}
                    onChange={(e) => setProfileEdits((p) => ({ ...p, [c.key]: e.target.value }))}>
                    <option value="">{sourceProfile ? `Source's (${sourceProfile.name})` : "Source's profile"}</option>
                    {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
                {open === c.key && <GuidePicker sourceId={source.id} channel={c} onPick={(id, name) => pick(c.key, id, name)} onClose={() => setOpen(null)} />}
              </li>
            ))}
            {filtered.length === 0 && <li className="px-3 py-6 text-center text-sm text-m3-muted">{channels.length ? 'No channels match.' : 'This source has no channels in the lineup yet.'}</li>}
            {filtered.length > shown && (
              <li className="px-3 py-2 text-center">
                <button type="button" className="btn-ghost" onClick={() => setShown((n) => n + PAGE)}>Show more ({(filtered.length - shown).toLocaleString()} left)</button>
              </li>
            )}
          </ul>

          {saveError && <p className="text-sm text-m3-error">{saveError.message}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-primary" disabled={!changes || saving} onClick={save}>
              {saving ? 'Saving and reading the guide again...' : changes ? `Save ${changes} change${changes === 1 ? '' : 's'}` : 'No changes yet'}
            </button>
            {changes > 0 && !saving && <button type="button" className="btn-ghost" onClick={() => { setGuideEdits({}); setProfileEdits({}); }}>Undo</button>}
            <span className="text-xs text-m3-muted">Saving reads the playlist and its guides again. A big guide takes a moment.</span>
          </div>
        </>
      )}
    </div>
  );
}
