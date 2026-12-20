import { useMemo, useState } from 'react';
import { useMyChannels, useSaveMyChannel, useDeleteMyChannel } from '../../hooks/useMyChannels';
import LoadingSpinner from '../shared/LoadingSpinner';
import { EMPTY_FORM, parseLinks, formToBody, channelToForm, whyNot, summary } from './myChannelForm';

// Settings → My channels. Make a channel from YouTube playlists, single
// videos and archive.org items: name it, give it a number, paste the links.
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
            {channel.category || 'Shows'} · {summary(channel.sources) || 'no links'} ·{' '}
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

export default function MyChannelsPanel() {
  const { data, isLoading, error } = useMyChannels();
  const saver = useSaveMyChannel();
  const remover = useDeleteMyChannel();
  const [form, setForm] = useState(EMPTY_FORM);
  const [asking, setAsking] = useState(null);
  const [saved, setSaved] = useState('');

  const channels = data?.channels || [];
  const editing = !!form.id;
  const busy = saver.isPending || remover.isPending;
  const read = useMemo(() => parseLinks(form.links), [form.links]);
  const blocked = whyNot(form, data?.limits, data?.nextNumber);
  const touched = form.name.trim() !== '' || form.links.trim() !== '';
  const set = (key) => (e) => {
    const value = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    setForm((f) => ({ ...f, [key]: value }));
    setSaved('');
    saver.reset();
  };
  const reset = () => {
    setForm(EMPTY_FORM);
    saver.reset();
  };

  const save = () => {
    if (blocked) return;
    const body = formToBody(form, data?.nextNumber);
    saver.mutate(body, {
      onSuccess: () => {
        setSaved(`${editing ? 'Saved' : 'Added'} channel ${body.channelNumber}, ${body.name}. Fetching its videos now, give it a few minutes before it has a schedule.`);
        setForm(EMPTY_FORM);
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
                onEdit={() => { setForm(channelToForm(ch)); setSaved(''); setAsking(null); saver.reset(); }}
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
            YouTube playlists or single videos, and archive.org items, collections or searches. Put a show name in front if you like: <span className="font-mono">Doug - https://…</span>
          </p>
          {read.sources.length > 0 && <p className="mt-1.5 text-xs text-m3-muted">{summary(read.sources)}</p>}
          {read.problems.slice(0, 5).map((p) => (
            <p key={p.line} className="mt-1.5 text-xs text-m3-error">Line {p.line}: {p.why}</p>
          ))}
        </div>

        {saver.isError && <p className="text-sm text-m3-error">{errorText(saver.error)}</p>}
        {saved && <p className="text-sm text-m3-muted">{saved}</p>}
        {touched && blocked && !saver.isError && read.problems.length === 0 && <p className="text-xs text-m3-muted">{blocked}</p>}

        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-primary" disabled={busy || !!blocked} onClick={save}>
            {saver.isPending ? 'Saving…' : editing ? 'Save changes' : 'Add channel'}
          </button>
          {(editing || touched) && (
            <button type="button" className="btn-ghost" disabled={busy} onClick={reset}>{editing ? 'Cancel' : 'Clear'}</button>
          )}
        </div>
      </section>
    </div>
  );
}
