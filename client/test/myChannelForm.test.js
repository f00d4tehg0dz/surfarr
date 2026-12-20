// Settings → My channels: reading pasted links and building what the server takes.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/components/settings/myChannelForm.js';

const PL = 'https://www.youtube.com/playlist?list=PLabcdefghijklmnop';

test('pasted links: a name in front is optional, blank lines and repeats are dropped', () => {
  const { sources, problems } = F.parseLinks([
    `Doug - ${PL}`,
    '',
    '  https://youtu.be/dQw4w9WgXcQ  ',
    `Doug again - ${PL}`,
    'Public Access | https://archive.org/details/public-access-tv',
    '1994 - Late Show - https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLzzzzzzzzzzzz',
    'https://www.youtube.com/show/VLPLshowshowshow?sbp=x',
  ].join('\r\n'));
  assert.deepEqual(problems, []);
  assert.deepEqual(sources, [
    { name: 'Doug', url: PL, kind: 'playlist' },
    { name: '', url: 'https://youtu.be/dQw4w9WgXcQ', kind: 'video' },
    { name: 'Public Access', url: 'https://archive.org/details/public-access-tv', kind: 'archive.org' },
    { name: '1994 - Late Show', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLzzzzzzzzzzzz', kind: 'playlist' },
    { name: '', url: 'https://www.youtube.com/show/VLPLshowshowshow?sbp=x', kind: 'playlist' },
  ]);
});

test('pasted links: each unusable line is named with its reason', () => {
  const { sources, problems } = F.parseLinks(`${PL}\njust some words\nhttps://vimeo.com/123\nhttps://www.youtube.com/feed/library\nhttps://youtube.com.evil.example/watch?v=dQw4w9WgXcQ`);
  assert.equal(sources.length, 1);
  assert.deepEqual(problems.map((p) => [p.line, p.why]), [
    [2, 'no link on this line'],
    [3, 'not a YouTube or archive.org link'],
    [4, 'not a playlist, a video or a channel'],
    [5, 'not a YouTube or archive.org link'],
  ]);
  assert.deepEqual(F.parseLinks(''), { sources: [], problems: [] });
  assert.deepEqual(F.parseLinks(null), { sources: [], problems: [] });
});

test('form → what the server takes', () => {
  assert.deepEqual(F.formToBody({ ...F.EMPTY_FORM, name: '  Saturday Night ', links: `Doug - ${PL}` }, 300), {
    name: 'Saturday Night', channelNumber: 300, shuffle: true, sources: [{ name: 'Doug', url: PL }], commercials: [], bumpers: [],
  });
  assert.deepEqual(F.formToBody({ ...F.EMPTY_FORM, id: 'my-saturday-night', name: 'Saturday Night', channelNumber: ' 412 ', category: 'Music Videos', shuffle: false, links: PL }, 300), {
    id: 'my-saturday-night', name: 'Saturday Night', channelNumber: 412, category: 'Music Videos', shuffle: false, sources: [{ name: '', url: PL }], commercials: [], bumpers: [],
  });
  assert.equal(F.formToBody({ ...F.EMPTY_FORM, name: 'x', channelNumber: '12a', links: PL }).channelNumber, '12a', 'a bad number is left for the server to refuse');
});

test('a saved channel goes back into the form as it was typed', () => {
  const form = F.channelToForm({ id: 'my-x', name: 'X', channelNumber: 301, category: null, shuffle: false, sources: [{ name: 'Doug', url: PL, kind: 'playlist' }, { name: '', url: 'https://youtu.be/dQw4w9WgXcQ', kind: 'video' }] });
  assert.deepEqual(form, { id: 'my-x', name: 'X', channelNumber: 301, category: '', shuffle: false, links: `Doug - ${PL}\nhttps://youtu.be/dQw4w9WgXcQ`, commercials: '', bumpers: '' });
  assert.deepEqual(F.formToBody(form).sources, [{ name: 'Doug', url: PL }, { name: '', url: 'https://youtu.be/dQw4w9WgXcQ' }]);
});

test('why the form cannot be saved yet', () => {
  const limits = { sources: 2, minNumber: 95, maxNumber: 9999 };
  const form = { ...F.EMPTY_FORM, name: 'X', links: PL };
  assert.equal(F.whyNot(form, limits, 300), '');
  assert.equal(F.whyNot({ ...form, name: ' ' }, limits, 300), 'Give the channel a name.');
  assert.equal(F.whyNot(form, limits, null), 'Pick a channel number from 95 to 9999.');
  assert.equal(F.whyNot({ ...form, channelNumber: '12' }, limits, 300), 'Pick a channel number from 95 to 9999.');
  assert.equal(F.whyNot({ ...form, links: '' }, limits, 300), 'Paste at least one link.');
  assert.equal(F.whyNot({ ...form, links: `${PL}\nnope` }, limits, 300), 'Line 2: no link on this line.');
  assert.equal(F.whyNot({ ...form, links: `${PL}\nhttps://youtu.be/aaaaaaaaaaa\nhttps://youtu.be/bbbbbbbbbbb` }, limits, 300), 'A channel can have up to 2 links.');
});

test('the count under the box', () => {
  assert.equal(F.summary(F.parseLinks(`${PL}\nhttps://youtu.be/aaaaaaaaaaa\nhttps://youtu.be/bbbbbbbbbbb\nhttps://archive.org/details/x`).sources), '1 playlist, 2 videos, 1 archive.org link');
  assert.equal(F.summary([]), '');
});

test('a YouTube channel page is a source', () => {
  const { sources, problems } = F.parseLinks('Retro ads - https://www.youtube.com/@RetroCommercials\nhttps://www.youtube.com/channel/UCabcdefghijklmnopqrstuv/videos\nhttps://www.youtube.com/c/SomeName');
  assert.deepEqual(problems, []);
  assert.deepEqual(sources.map((s) => [s.name, s.kind]), [['Retro ads', 'channel'], ['', 'channel'], ['', 'channel']]);
  assert.equal(F.summary(sources), '3 YouTube channels');
  assert.equal(F.linkKind('https://youtu.be/@RetroCommercials'), '');
});

test('commercial and bumper links travel with the channel', () => {
  const form = { ...F.EMPTY_FORM, name: 'X', links: PL, commercials: `80s ads - ${PL}\n\nhttps://www.youtube.com/@RetroCommercials`, bumpers: 'https://archive.org/details/tv-idents' };
  const body = F.formToBody(form, 300);
  assert.deepEqual(body.commercials, [{ name: '80s ads', url: PL }, { name: '', url: 'https://www.youtube.com/@RetroCommercials' }]);
  assert.deepEqual(body.bumpers, [{ name: '', url: 'https://archive.org/details/tv-idents' }]);
  const back = F.channelToForm({ id: 'my-x', name: 'X', channelNumber: 300, sources: [{ name: '', url: PL }], commercials: body.commercials, bumpers: body.bumpers });
  assert.equal(back.commercials, `80s ads - ${PL}\nhttps://www.youtube.com/@RetroCommercials`);
  assert.equal(back.bumpers, 'https://archive.org/details/tv-idents');
  const limits = { sources: 200, breakSources: 1, minNumber: 95, maxNumber: 9999 };
  assert.equal(F.whyNot(form, limits, 300), 'Up to 1 links for commercials.');
  assert.equal(F.whyNot({ ...form, commercials: '', bumpers: 'nope' }, limits, 300), 'Bumpers, line 1: no link on this line.');
});

test('what "Check links" sends, and how each answer reads', () => {
  const many = Array.from({ length: 29 }, (_, i) => `https://youtu.be/aaaaaaaaa${String(i).padStart(2, '0')}`).join('\n');
  const body = F.formToCheck({ ...F.EMPTY_FORM, category: 'Cartoons', links: many, commercials: `${PL}\nhttps://youtu.be/bbbbbbbbbbb`, bumpers: 'https://archive.org/details/x' });
  assert.deepEqual([body.sources.length, body.commercials.length, 'bumpers' in body, body.category], [29, 1, false, 'Cartoons'], 'thirty links at most, in the order of the boxes');
  assert.deepEqual(F.formToCheck(F.EMPTY_FORM), {});
  const line = (r) => F.checkLine({ url: 'https://www.youtube.com/playlist?list=PLx', name: '', ...r }, 'Shows');
  assert.deepEqual(line({ ok: true, total: 48, kept: 48 }), { label: 'youtube.com/playlist?list=PLx', bad: false, text: '48 videos' });
  assert.deepEqual(line({ name: 'Doug', ok: true, total: 48, kept: 40 }), { label: 'Doug', bad: false, text: '48 videos, 40 fit a Shows channel' });
  assert.equal(line({ ok: true, total: 1, kept: 0 }).text, '1 video, but none fit a Shows channel (too short or not episodes)');
  assert.deepEqual([line({ ok: true, total: 0, kept: 0 }).bad, line({ ok: true, total: 0, kept: 0 }).text], [true, 'nothing in it']);
  assert.deepEqual(line({ ok: false, error: 'This playlist does not exist' }), { label: 'youtube.com/playlist?list=PLx', bad: true, text: 'This playlist does not exist' });
});
