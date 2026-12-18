// The thinking behind Settings → IPTV, kept apart from the markup: turning
// the form into a source config and back, and working out which channels
// are ticked.

export const EMPTY_FORM = { name: '', iptv: '', epg: '', numbering: 'start', channelNumberStart: '', numberOffset: '', group: '' };

export function formToConfig(form, fallbackStart) {
  const cfg = {};
  if (form.name.trim()) cfg.name = form.name.trim();
  cfg.iptv = form.iptv.trim();
  if (form.epg.trim()) cfg.epg = form.epg.trim();
  const start = String(form.channelNumberStart).trim() || String(fallbackStart || '');
  if (start) cfg.channelNumberStart = start;
  if (form.numbering === 'keep') cfg.keepNumbers = true;
  if (form.numbering === 'offset') cfg.numberOffset = String(form.numberOffset).trim() || '0';
  if (form.group.trim()) cfg.group = form.group.trim();
  return cfg;
}

export function configToForm(cfg) {
  return {
    name: cfg.name || '',
    iptv: cfg.iptv || cfg.m3u || '',
    epg: cfg.epg || '',
    numbering: cfg.keepNumbers ? 'keep' : cfg.numberOffset !== undefined ? 'offset' : 'start',
    channelNumberStart: cfg.channelNumberStart ?? '',
    numberOffset: cfg.numberOffset ?? '',
    group: cfg.group || '',
  };
}

// "include" may name a channel by tvg-id, by name or by key.
// null = the config has no picks (it follows the whole playlist).
export function chosenKeys(channels, include) {
  if (!Array.isArray(include) || !include.length) return null;
  const want = new Set(include.map((s) => String(s).trim().toLowerCase()));
  return new Set(
    channels
      .filter((c) => want.has(c.key.toLowerCase()) || (c.tvgId && want.has(c.tvgId.toLowerCase())) || want.has(c.name.toLowerCase()))
      .map((c) => c.key)
  );
}

export function filterChannels(channels, search, group) {
  const q = String(search || '').trim().toLowerCase();
  return channels.filter(
    (c) => (group === null || c.group === group) && (!q || c.name.toLowerCase().includes(q) || (c.tvgId || '').toLowerCase().includes(q))
  );
}

/**
 * The config to save. The channel list came from the playlist that was read;
 * everything else (name, numbering, group) is taken from the form as it
 * stands now, or from the JSON that was read.
 * With every channel ticked there is no "include": the source then follows
 * the playlist, new channels and all.
 */
export function buildSaveConfig({ mode, form, preview, selected, editing, nextStart }) {
  const base = mode === 'json' ? { ...preview.config } : formToConfig(form, nextStart);
  if (!base.name) base.name = preview.config.name;
  if (mode !== 'json' && editing && !editing.enabled) base.enabled = false; // editing does not switch it back on
  delete base.include;
  const whole = !preview.truncated && selected.size === preview.total;
  return whole ? base : { ...base, include: [...selected] };
}
