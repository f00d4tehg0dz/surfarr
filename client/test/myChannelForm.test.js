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
  const { sources, problems } = F.parseLinks(`${PL}\njust some words\nhttps://vimeo.com/123\nhttps://www.youtube.com/@somechannel\nhttps://youtube.com.evil.example/watch?v=dQw4w9WgXcQ`);
  assert.equal(sources.length, 1);
  assert.deepEqual(problems.map((p) => [p.line, p.why]), [
    [2, 'no link on this line'],
    [3, 'not a YouTube or archive.org link'],
    [4, 'not a playlist or a video'],
    [5, 'not a YouTube or archive.org link'],
  ]);
  assert.deepEqual(F.parseLinks(''), { sources: [], problems: [] });
  assert.deepEqual(F.parseLinks(null), { sources: [], problems: [] });
});

test('form → what the server takes', () => {
  assert.deepEqual(F.formToBody({ ...F.EMPTY_FORM, name: '  Saturday Night ', links: `Doug - ${PL}` }, 300), {
    name: 'Saturday Night', channelNumber: 300, shuffle: true, sources: [{ name: 'Doug', url: PL }],
  });
  assert.deepEqual(F.formToBody({ id: 'my-saturday-night', name: 'Saturday Night', channelNumber: ' 412 ', category: 'Music Videos', shuffle: false, links: PL }, 300), {
    id: 'my-saturday-night', name: 'Saturday Night', channelNumber: 412, category: 'Music Videos', shuffle: false, sources: [{ name: '', url: PL }],
  });
  assert.equal(F.formToBody({ ...F.EMPTY_FORM, name: 'x', channelNumber: '12a', links: PL }).channelNumber, '12a', 'a bad number is left for the server to refuse');
});

test('a saved channel goes back into the form as it was typed', () => {
  const form = F.channelToForm({ id: 'my-x', name: 'X', channelNumber: 301, category: null, shuffle: false, sources: [{ name: 'Doug', url: PL, kind: 'playlist' }, { name: '', url: 'https://youtu.be/dQw4w9WgXcQ', kind: 'video' }] });
  assert.deepEqual(form, { id: 'my-x', name: 'X', channelNumber: 301, category: '', shuffle: false, links: `Doug - ${PL}\nhttps://youtu.be/dQw4w9WgXcQ` });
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
