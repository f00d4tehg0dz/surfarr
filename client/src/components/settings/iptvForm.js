// The thinking behind Settings → IPTV, kept apart from the markup: turning
// the form into a source config and back, and working out which channels
// are ticked.

// epg: one guide address per line (a source can have several)
// removeFromNames: words taken out of every channel name, comma separated ("USA, HD")
export const EMPTY_FORM = { name: '', iptv: '', epg: '', numbering: 'start', channelNumberStart: '', numberOffset: '', group: '', profile: '', removeFromNames: '' };

const lines = (text) => String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

export function formToConfig(form, fallbackStart) {
  const cfg = {};
  if (form.name.trim()) cfg.name = form.name.trim();
  cfg.iptv = form.iptv.trim();
  const epgs = lines(form.epg);
  if (epgs.length) cfg.epg = epgs.length === 1 ? epgs[0] : epgs;
  const start = String(form.channelNumberStart).trim() || String(fallbackStart || '');
  if (start) cfg.channelNumberStart = start;
  if (form.numbering === 'keep') cfg.keepNumbers = true;
  if (form.numbering === 'offset') cfg.numberOffset = String(form.numberOffset).trim() || '0';
  if (form.group.trim()) cfg.group = form.group.trim();
  if (form.profile && form.profile !== 'ffmpeg') cfg.profile = form.profile;
  const words = [...new Set(String(form.removeFromNames || '').split(',').map((w) => w.trim()).filter(Boolean))];
  if (words.length) cfg.removeFromNames = words;
  return cfg;
}

export function configToForm(cfg) {
  return {
    name: cfg.name || '',
    iptv: cfg.iptv || cfg.m3u || '',
    epg: [].concat(cfg.epg || []).join('\n'),
    numbering: cfg.keepNumbers ? 'keep' : cfg.numberOffset !== undefined ? 'offset' : 'start',
    channelNumberStart: cfg.channelNumberStart ?? '',
    numberOffset: cfg.numberOffset ?? '',
    group: cfg.group || '',
    profile: cfg.profile || '',
    removeFromNames: [].concat(cfg.removeFromNames || []).join(', '),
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
  // The form has no fields for these: guide channels picked by hand and
  // per-channel profiles (the Channels list sets them) survive an edit.
  if (mode !== 'json' && editing) {
    if (editing.config.epgMap) base.epgMap = editing.config.epgMap;
    if (editing.config.profiles) base.profiles = editing.config.profiles;
    if (editing.config.names) base.names = editing.config.names;
  }
  delete base.include;
  const whole = !preview.truncated && selected.size === preview.total;
  return whole ? base : { ...base, include: [...selected] };
}

// ---------------------------------------------------------------------------
// A source's channel list: guide picked by hand, profile per channel
// ---------------------------------------------------------------------------

// What to look for in the guide for a channel: its name without the country
// tag and "HD" that playlists like to add ("USA  FOX NEWS HD" → "FOX NEWS").
export function searchHint(name) {
  return String(name || '')
    // (The separators are spelled out one by one: written as a bracket set
    // with a colon in it, Tailwind reads it as a CSS class and the build breaks.)
    .replace(/^[[(](?:usa?|uk|gb|ca|can|au|aus|de|fr|it|es|nl|mx|br|in|ie|nz)[\])]\s*(?:-|:|\|)?\s*/i, '')
    .replace(/^(?:usa?|uk|gb|ca|can|au|aus|de|fr|it|es|nl|mx|br|in|ie|nz)(?:\s*(?:-|:|\|)\s*|\s{2,})/i, '')
    .replace(/\b(?:uhd|fhd|hd|sd|4k|8k|hevc|h\.?26[45]|1080[pi]?|720p?|480[pi]?)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The source config with the edits made in the channel list folded in.
 * edits.guide:   { [key]: guide id | '' (no guide) | null (back to automatic) }
 * edits.profile: { [key]: profile id | '' (the source's own) }
 * edits.name:    { [key]: a name | '' (back to the playlist's) }
 */
export function applyChannelEdits(config, edits) {
  const epgMap = { ...(config.epgMap || {}) };
  for (const [key, value] of Object.entries(edits.guide || {})) {
    if (value === null) delete epgMap[key];
    else epgMap[key] = value;
  }
  const profiles = { ...(config.profiles || {}) };
  for (const [key, value] of Object.entries(edits.profile || {})) {
    if (!value) delete profiles[key];
    else profiles[key] = value;
  }
  const names = { ...(config.names || {}) };
  for (const [key, value] of Object.entries(edits.name || {})) {
    const name = String(value || '').trim();
    if (!name) delete names[key];
    else names[key] = name.slice(0, 80);
  }
  const next = { ...config };
  delete next.epgMap;
  delete next.profiles;
  delete next.names;
  if (Object.keys(epgMap).length) next.epgMap = epgMap;
  if (Object.keys(profiles).length) next.profiles = profiles;
  if (Object.keys(names).length) next.names = names;
  return next;
}

export function filterSourceChannels(channels, search, only) {
  const q = String(search || '').trim().toLowerCase();
  return channels.filter(
    (c) => (only !== 'missing' || !c.guide) && (!q || c.name.toLowerCase().includes(q) || (c.sourceName || '').toLowerCase().includes(q) || String(c.channelNumber).includes(q) || (c.guide?.name || '').toLowerCase().includes(q))
  );
}

// ---------------------------------------------------------------------------
// Stream profiles
// ---------------------------------------------------------------------------

export const EMPTY_PROFILE = {
  name: '', mode: 'ffmpeg', userAgent: '', referer: '', headers: '', resolution: '', videoBitrate: '', audioBitrate: '',
  deinterlace: false, reconnect: true, timeoutSeconds: '', analyze: '',
};

// "Origin: https://example.com" per line ↔ { Origin: 'https://example.com' }
export function textToHeaders(text) {
  const out = {};
  for (const line of lines(text)) {
    const at = line.indexOf(':');
    if (at <= 0) throw new Error(`"${line}" is not a header. Write it as Name: value`);
    out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

export function headersToText(headers) {
  return Object.entries(headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n');
}

export function profileToForm(p) {
  return {
    ...EMPTY_PROFILE,
    name: p.name || '', mode: p.mode || 'ffmpeg', userAgent: p.userAgent || '', referer: p.referer || '', headers: headersToText(p.headers),
    resolution: p.resolution || '', videoBitrate: p.videoBitrate ?? '', audioBitrate: p.audioBitrate ?? '',
    deinterlace: !!p.deinterlace, reconnect: p.reconnect !== false, timeoutSeconds: p.timeoutSeconds ?? '', analyze: p.analyze || '',
  };
}

// Throws (with a message for the form) when the headers can't be read
export function formToProfile(form) {
  const p = { name: form.name.trim(), mode: form.mode };
  if (form.userAgent.trim()) p.userAgent = form.userAgent.trim();
  if (form.referer.trim()) p.referer = form.referer.trim();
  const headers = textToHeaders(form.headers);
  if (Object.keys(headers).length) p.headers = headers;
  if (form.resolution) p.resolution = form.resolution;
  if (String(form.videoBitrate).trim()) p.videoBitrate = String(form.videoBitrate).trim();
  if (String(form.audioBitrate).trim()) p.audioBitrate = String(form.audioBitrate).trim();
  if (form.deinterlace) p.deinterlace = true;
  if (!form.reconnect) p.reconnect = false;
  if (String(form.timeoutSeconds).trim()) p.timeoutSeconds = String(form.timeoutSeconds).trim();
  if (form.analyze) p.analyze = form.analyze;
  return p;
}

const HOW = { manual: 'picked by you', id: 'matched by tvg-id', name: 'matched by name', similar: 'matched by a similar name' };
export const howText = (how) => HOW[how] || '';
