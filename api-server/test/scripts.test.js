'use strict';

// The import scripts' helpers: reading archive.org listings and matching
// Wikipedia episode lists to shows. (The parts that need no network.)

const test = require('node:test');
const assert = require('node:assert/strict');
const archive = require('../scripts/lib/archive');
const episodes = require('../scripts/lib/episodeTitles');

test('parseLength reads seconds however archive.org writes them', () => {
  assert.equal(archive.parseLength('1325.4'), 1325);
  assert.equal(archive.parseLength(90), 90);
  assert.equal(archive.parseLength('22:05'), 1325);
  assert.equal(archive.parseLength('1:02:03'), 3723);
  assert.equal(archive.parseLength(' 45 '), 45);
  for (const junk of [null, undefined, '', 'about an hour', '1:xx']) assert.equal(archive.parseLength(junk), 0, String(junk));
});

test('englishLanguage: English or unsaid passes, anything else does not', () => {
  for (const language of [undefined, [], 'eng', 'English', 'en-US', ['fre', 'eng'], 'ENGLISH']) assert.equal(archive.englishLanguage({ language }), true, JSON.stringify(language));
  for (const language of ['fre', 'Spanish', ['ger', 'ita'], 'enochian']) assert.equal(archive.englishLanguage({ language }), false, JSON.stringify(language));
  assert.equal(archive.englishLanguage(null), true);
});

test('playableFiles: one MP4 per episode, the best copy, in episode order', () => {
  const files = [
    { name: 'Show - 10.mp4', format: 'h.264', source: 'derivative', original: 'Show - 10.avi' },
    { name: 'Show - 2.mp4', format: 'h.264', source: 'derivative', original: 'Show - 2.avi' },
    { name: 'Show - 2.ia.mp4', format: 'MPEG4', source: 'derivative', original: 'Show - 2.avi' },
    { name: 'Show - 2.avi', format: 'Cinepack', source: 'original' },
    { name: 'Show - 1.mp4', format: 'h.264', source: 'original' },
    { name: 'Show - 1.ogv', format: 'Ogg Video', source: 'derivative', original: 'Show - 1.mp4' },
    { name: 'cover.jpg', format: 'JPEG' }, { name: 'Show_meta.xml', format: 'Metadata' }, { name: 'thumbs/Show - 1.mp4_000001.jpg', format: 'Thumbnail' },
  ];
  assert.deepEqual(archive.playableFiles(files).map((f) => f.name), ['Show - 1.mp4', 'Show - 2.mp4', 'Show - 10.mp4'], '2 before 10, and the h.264 copy over the smaller derivative');
  assert.deepEqual(archive.playableFiles([]), []);
  assert.deepEqual(archive.playableFiles(null), []);
});

test('archive.org addresses: which they are and what item they name', () => {
  assert.equal(archive.parseArchiveUrl('https://archive.org/details/unsolved-mysteries-s01'), 'unsolved-mysteries-s01');
  assert.equal(archive.parseArchiveUrl('https://archive.org/download/some.item_1/file.mp4'), 'some.item_1');
  assert.equal(archive.parseArchiveUrl('http://www.archive.org/embed/Item%20Name?start=3#t'), 'Item Name');
  assert.equal(archive.parseArchiveUrl('https://archive.org/details/100%real'), '100%real', 'a stray % is taken as typed, not thrown on');
  assert.equal(archive.parseArchiveUrl('https://www.youtube.com/watch?v=aaaaaaaaaaa'), null);
  assert.equal(archive.parseArchiveUrl('https://archive.org/search?query=x'), null);
  for (const url of ['https://archive.org/details/x', 'http://www.archive.org/search?query=y', ' https://archive.org/embed/z ']) assert.equal(archive.isArchiveUrl(url), true, url);
  for (const url of ['https://www.youtube.com/playlist?list=PLx', 'https://archive.org/about', 'https://notarchive.org/details/x', '', null]) assert.equal(archive.isArchiveUrl(url), false, String(url));
  assert.equal(archive.searchUrl('subject:"saturday morning" AND year:1985'), 'https://archive.org/search?query=subject%3A%22saturday%20morning%22%20AND%20year%3A1985');
});

test('a Wikipedia episode list is only used for the show it is about', () => {
  const { pageMatchesShow } = episodes;
  assert.equal(pageMatchesShow('List of Heathcliff episodes', 'Heathcliff and the Catillac Cats'), true);
  assert.equal(pageMatchesShow('List of Batman: The Animated Series episodes', 'Batman: The Animated Series'), true);
  assert.equal(pageMatchesShow("List of Dexter's Laboratory episodes", "Dexter's Laboratory"), true);
  assert.equal(pageMatchesShow('List of DuckTales episodes', 'Duck Tales (1987)'), true, 'spacing aside');
  assert.equal(pageMatchesShow("List of Charlie's Angels episodes", 'Charlie Brown'), false);
  assert.equal(pageMatchesShow('List of One Piece episodes', 'The Funky Phantom'), false);
  assert.equal(pageMatchesShow('Heathcliff (comic strip)', 'Heathcliff'), false, 'not an episode list at all');
  assert.equal(pageMatchesShow('List of episodes', 'Anything'), false, 'a title with no name in it matches nothing');
});

test('episode-title cache names', () => {
  assert.equal(episodes.slugify("Dexter's Laboratory"), 'dexter-s-laboratory');
  assert.equal(episodes.slugify('  Batman: The Animated Series!  '), 'batman-the-animated-series');
  assert.equal(episodes.hasCache('a show nobody has looked up, ever'), false);
  assert.deepEqual(episodes.cachedEpisodeTitles('a show nobody has looked up, ever'), []);
});
