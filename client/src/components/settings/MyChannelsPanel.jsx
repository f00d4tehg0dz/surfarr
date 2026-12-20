import { useMemo, useState } from 'react';
import { useMyChannels, useSaveMyChannel, useDeleteMyChannel, useCheckMyChannel } from '../../hooks/useMyChannels';
import LoadingSpinner from '../shared/LoadingSpinner';
import { EMPTY_FORM, parseLinks, formToBody, formToCheck, checkLine, channelToForm, whyNot, summary } from './myChannelForm';

// Settings → My channels. Make a channel from YouTube playlists, channels,
// single videos and archive.org items: name it, give it a number, paste the links.
// Underneath it is an ordinary plugin in the plugins folder.

const EXAMPLE = `Doug - https://www.youtube.com/playlist?list=PL...
Rugrats - https://www.youtube.com/playlist?list=PL...
https://archive.org/details/some-item`;

const errorText = (err) => err?.response?.data?.error || err?.message || 'Something went wrong';
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function ChannelRow({ channel, busy, asking, onEdit, onAskRemove, onRemove }) {
  return (
    <li className="rounded-m3-sm border border-m3-border bg-m3-bg/40 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate font-display text-base font-bold text-m3-text">
            <span className="font-mono text-m3-primary">{channel.channelNumber}</span> {channel.name}
          </div>
          <div className="mt-0.5 text-xs text-m3-muted">
            {channel.category || 'Shows'} · {summary(channel.sources) || 'no links'}
            {(channel.commercials?.length || channel.bumpers?.length) ? ' · with breaks' : ''} ·{' '}
            {channel.lastVideoSync ? count(channel.videoCount, 'video', 'videos') : 'fetching videos…'}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-ghost" disabled={busy} onClick={onEdit}>Edit</button>
          {asking ? (
            <button type="button" className="btn-danger !px-3 !py-1.5" disabled={busy} onClick={onRemove}>Remove channel {channel.channelNumber}</button>
          ) : (
            <button type="button" className="btn-ghost hover:!text-m3-error" disabled={busy} onClick={onAskRemove}>Remove</button>
          )}
        </div>
      </div>
    </li>
  );
}

// What "Check links" found, a line per link
function CheckResults({ data }) {
  const groups = [['sources', 'Links', data.category], ['commercials', 'Commercials', 'Commercials'], ['bumpers', 'Bumpers', 'Bumpers']];
  return (
    <div className="rounded-m3-sm border border-m3-border bg-m3-bg/40 p-3.5 text-xs">
      {groups.filter(([key]) => data[key]?.length).map(([key, title, category]) => (
        <div key={key} className="mb-2 last:mb-0">
          <div className="eyebrow">{title}</div>
          <ul className="mt-1 space-y-1">
            {data[key].map((result) => {
              const line = checkLine(result, category);
              return (
                <li key={result.url} className={line.bad ? 'text-m3-error' : 'text-m3-muted'}>
                  <span className="font-mono text-m3-text">{line.label}</span> {line.text}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

export default function MyChannelsPanel() {
  const { data, isLoading, error } = useMyChannels();
  const saver = useSaveMyChannel();
  const remover = useDeleteMyChannel();
  const checker = useCheckMyChannel();
  const [form, setForm] = useState(EMPTY_FORM);
  const [asking, setAsking] = useState(null);
  const [saved, setSaved] = useState('');

  const channels = data?.channels || [];
  const editing = !!form.id;
  const busy = saver.isPending || remover.isPending || checker.isPending;
  const read = useMemo(() => parseLinks(form.links), [form.links]);
  const blocked = whyNot(form, data?.limits, data?.nextNumber);
  const touched = form.name.trim() !== '' || form.links.trim() !== '';
  const breaks = { commercials: parseLinks(form.commercials), bumpers: parseLinks(form.bumpers) };
  const anyLinks = read.sources.length + breaks.commercials.sources.length + breaks.bumpers.sources.length;
  const checkLimit = data?.limits?.check || 30;
  const set = (key) => (e) => {
    const value = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    setSaved('');
    saver.reset();
    if (key !== 'name' && key !== 'channelNumber' && key !== 'shuffle') checker.reset();
  };
  const reset = () => {
    setForm(EMPTY_FORM);
    saver.reset();
    checker.reset();
  };
  const check = () => checker.mutate(formToCheck(form, checkLimit));

  const save = () => {
    if (blocked) return;
    const body = formToBody(form, data?.nextNumber);
    saver.mutate(body, {
      onSuccess: () => {
        setSaved(`${editing ? 'Saved' : 'Added'} channel ${body.channelNumber}, ${body.name}. Fetching its videos now, give it a few minutes before it has a schedule.`);
        setForm(EMPTY_FORM);
        checker.reset();
      },
    });
  };
  const remove = (id) => {
    remover.mutate(id, {
      onSuccess: () => {
        setAsking(null);
        if (form.id === id) reset();
      },
    });
  };

  if (isLoading) {
    return (
      <div className="flex h-40 items-center justify-center">
        <LoadingSpinner size="lg" text="Loading your channels..." />
      </div>
    );
  }
  if (error) {
    return <div className="panel p-5 text-sm text-m3-error sm:p-6">Could not load your channels: {errorText(error)}</div>;
  }

  return (
    <div className="space-y-6">
      <section className="panel space-y-3 p-5 sm:p-6">
        <div>
          <div className="eyebrow">Your channels</div>
          <p className="mt-1 text-sm text-m3-muted">
            Channels you made here. They show up in the guide, the M3U and your TV apps like every other channel.
          </p>
        </div>
        {channels.length === 0 ? (
          <div className="px-3 py-6 text-center text-sm text-m3-muted">None yet. Make your first one below.</div>
        ) : (
          <ul className="space-y-2">
            {channels.map((ch) => (
              <ChannelRow
                key={ch.id}
                channel={ch}
                busy={busy}
                asking={asking === ch.id}
                onEdit={() => { setForm(channelToForm(ch)); setSaved(''); setAsking(null); saver.reset(); checker.reset(); }}
                onAskRemove={() => setAsking(ch.id)}
                onRemove={() => remove(ch.id)}
              />
            ))}
          </ul>
        )}
        {remover.isError && <p className="text-sm text-m3-error">{errorText(remover.error)}</p>}
      </section>

      <section className="panel space-y-4 p-5 sm:p-6">
        <div>
          <div className="eyebrow">{editing ? 'Change a channel' : 'Make a channel'}</div>
          <p className="mt-1 text-sm text-m3-muted">
            Name it, give it a number and paste the links. Everything in the playlists becomes the channel's schedule.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="my-name">Name</label>
            <input id="my-name" className="input" type="text" maxLength={data?.limits?.name || 60} placeholder="Saturday Night" value={form.name} onChange={set('name')} />
          </div>
          <div>
            <label className="label" htmlFor="my-number">Channel number</label>
            <input id="my-number" className="input font-mono" type="text" inputMode="numeric" placeholder={String(data?.nextNumber || '')} value={form.channelNumber} onChange={set('channelNumber')} />
            <p className="mt-1.5 text-xs text-m3-muted">Leave empty for the next free one.</p>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="my-type">What's on it</label>
            <select id="my-type" className="input" value={form.category} onChange={set('category')}>
              <option value="">Shows (full episodes)</option>
              {(data?.categories || []).filter((c) => c !== 'Shows').map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <p className="mt-1.5 text-xs text-m3-muted">Short videos are dropped from a Shows channel. Pick Music Videos, Commercials or the like for those.</p>
          </div>
          <div className="flex items-start pt-6">
            <label className="flex cursor-pointer items-center gap-2 text-sm text-m3-text">
              <input type="checkbox" checked={form.shuffle} onChange={set('shuffle')} />
              Shuffle (off plays the links in order)
            </label>
          </div>
        </div>

        <div>
          <label className="label" htmlFor="my-links">Links, one per line</label>
          <textarea id="my-links" className="input font-mono" rows={8} spellCheck={false} placeholder={EXAMPLE} value={form.links} onChange={set('links')} />
          <p className="mt-1.5 text-xs text-m3-muted">
            YouTube playlists, channels or single videos, and archive.org items, collections or searches. Put a show name in front if you like: <span className="font-mono">Doug - https://…</span>
          </p>
          {read.sources.length > 0 && <p className="mt-1.5 text-xs text-m3-muted">{summary(read.sources)}</p>}
          {read.problems.slice(0, 5).map((p) => (
            <p key={p.line} className="mt-1.5 text-xs text-m3-error">Line {p.line}: {p.why}</p>
          ))}
        </div>

        <details className="rounded-m3-sm border border-m3-border bg-m3-bg/40 p-3.5" open={form.commercials.trim() !== '' || form.bumpers.trim() !== '' || undefined}>
          <summary className="cursor-pointer text-sm font-medium text-m3-text">Commercial breaks (optional)</summary>
          <p className="mt-2 text-xs text-m3-muted">
            Clips to play between episodes: a bumper, a few commercials, a bumper. Same kind of links as above. Leave both empty for no breaks.
          </p>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            {[['commercials', 'Commercials'], ['bumpers', 'Bumpers and idents']].map(([key, title]) => (
              <div key={key}>
                <label className="label" htmlFor={`my-${key}`}>{title}</label>
                <textarea id={`my-${key}`} className="input font-mono" rows={4} spellCheck={false} value={form[key]} onChange={set(key)} />
                {breaks[key].sources.length > 0 && <p className="mt-1.5 text-xs text-m3-muted">{summary(breaks[key].sources)}</p>}
                {breaks[key].problems.slice(0, 3).map((p) => (
                  <p key={p.line} className="mt-1.5 text-xs text-m3-error">Line {p.line}: {p.why}</p>
                ))}
              </div>
            ))}
          </div>
        </details>

        {checker.isPending && <p className="text-sm text-m3-muted">Reading the links. A long playlist can take a minute…</p>}
        {checker.isError && <p className="text-sm text-m3-error">{errorText(checker.error)}</p>}
        {checker.data && !checker.isPending && <CheckResults data={checker.data} />}
        {checker.data && !checker.isPending && anyLinks > checkLimit && (
          <p className="text-xs text-m3-muted">Checked the first {checkLimit} links.</p>
        )}

        {saver.isError && <p className="text-sm text-m3-error">{errorText(saver.error)}</p>}
        {saved && <p className="text-sm text-m3-muted">{saved}</p>}
        {touched && blocked && !saver.isError && read.problems.length === 0 && <p className="text-xs text-m3-muted">{blocked}</p>}

        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={busy || !!blocked} onClick={save}>
            {saver.isPending ? 'Saving…' : editing ? 'Save changes' : 'Add channel'}
          </button>
          <button type="button" className="btn-secondary" disabled={busy || anyLinks === 0} onClick={check}>
            {checker.isPending ? 'Checking…' : 'Check links'}
          </button>
          {(editing || touched) && (
            <button type="button" className="btn-ghost" disabled={busy} onClick={reset}>{editing ? 'Cancel' : 'Clear'}</button>
          )}
        </div>
      </section>
    </div>
  );
}
