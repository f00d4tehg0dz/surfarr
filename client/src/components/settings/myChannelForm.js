// The thinking behind Settings → My channels, kept apart from the markup:
// reading the pasted links, and turning the form into what the server takes
// and back. The server checks everything again; this is so mistakes show up
// while typing.

export const EMPTY_FORM = { id: '', name: '', channelNumber: '', category: '', shuffle: true, links: '' };

const HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'archive.org', 'www.archive.org'];

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

// What a link is, in a word, for the list of links under the box
export function linkKind(url) {
  const host = hostOf(url);
  if (!HOSTS.includes(host)) return '';
  if (host === 'archive.org' || host === 'www.archive.org') return 'archive.org';
  if (/(\?|&)list=|\/show\/VL/.test(url)) return 'playlist';
  if (/(\?|&)v=|youtu\.be\/|\/(live|shorts|embed)\//.test(url)) return 'video';
  return '';
}

// One link per line, with an optional name in front: "Doug - https://…".
// Returns the sources and, for every line that is not usable, why.
export function parseLinks(text) {
  const sources = [];
  const problems = [];
  const seen = new Set();
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const url = (line.match(/https?:\/\/\S+/) || [])[0];
    if (!url) {
      problems.push({ line: i + 1, text: line, why: 'no link on this line' });
      return;
    }
    const kind = linkKind(url);
    if (!kind) {
      problems.push({ line: i + 1, text: line, why: HOSTS.includes(hostOf(url)) ? 'not a playlist or a video' : 'not a YouTube or archive.org link' });
      return;
    }
    if (seen.has(url)) return;
    seen.add(url);
    const name = line.slice(0, line.indexOf(url)).replace(/\s*(-|\|)\s*$/, '').trim();
    sources.push({ name, url, kind });
  });
  return { sources, problems };
}

export function formToBody(form, fallbackNumber) {
  const number = String(form.channelNumber).trim() || String(fallbackNumber || '');
  const body = {
    name: form.name.trim(),
    channelNumber: /^\d+$/.test(number) ? Number(number) : number,
    shuffle: form.shuffle !== false,
    sources: parseLinks(form.links).sources.map(({ name, url }) => ({ name, url })),
  };
  if (form.category) body.category = form.category;
  if (form.id) body.id = form.id;
  return body;
}

export function channelToForm(ch) {
  return {
    id: ch.id,
    name: ch.name || '',
    channelNumber: ch.channelNumber ?? '',
    category: ch.category || '',
    shuffle: ch.shuffle !== false,
    links: (ch.sources || []).map((s) => (s.name ? `${s.name} - ${s.url}` : s.url)).join('\n'),
  };
}

// Why the form can't be saved yet, in words. '' = it can.
export function whyNot(form, limits, fallbackNumber) {
  const { sources, problems } = parseLinks(form.links);
  if (!form.name.trim()) return 'Give the channel a name.';
  const number = String(form.channelNumber).trim() || String(fallbackNumber || '');
  const min = limits?.minNumber ?? 95;
  const max = limits?.maxNumber ?? 9999;
  if (!/^\d+$/.test(number) || Number(number) < min || Number(number) > max) return `Pick a channel number from ${min} to ${max}.`;
  if (problems.length) return `Line ${problems[0].line}: ${problems[0].why}.`;
  if (!sources.length) return 'Paste at least one link.';
  if (limits?.sources && sources.length > limits.sources) return `A channel can have up to ${limits.sources} links.`;
  return '';
}

export function summary(sources) {
  const n = (kind) => sources.filter((s) => s.kind === kind).length;
  const parts = [];
  const add = (count, one, many) => { if (count) parts.push(`${count} ${count === 1 ? one : many}`); };
  add(n('playlist'), 'playlist', 'playlists');
  add(n('video'), 'video', 'videos');
  add(n('archive.org') + n('archive'), 'archive.org link', 'archive.org links');
  add(n('other'), 'other link', 'other links');
  return parts.join(', ');
}
