'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const archive = require('../src/content/archive');
const filter = require('../src/content/contentFilter');

test('isArchiveUrl / parseArchiveUrl', () => {
  for (const url of ['https://archive.org/details/some-item', 'http://www.archive.org/download/some-item/file.mp4', 'https://archive.org/embed/some-item', 'https://archive.org/search?query=mst3k', '  https://archive.org/details/x  ']) {
    assert.equal(archive.isArchiveUrl(url), true, url);
  }
  for (const url of ['https://www.youtube.com/playlist?list=PL1', 'https://notarchive.org/details/x', 'https://archive.org/', '', null]) {
    assert.equal(archive.isArchiveUrl(url), false, String(url));
  }
  assert.equal(archive.parseArchiveUrl('https://archive.org/details/some-item'), 'some-item');
  assert.equal(archive.parseArchiveUrl('https://archive.org/download/some-item/file.mp4'), 'some-item');
  assert.equal(archive.parseArchiveUrl('https://archive.org/details/caf%C3%A9?tab=about#x'), 'café');
  assert.equal(archive.parseArchiveUrl('https://archive.org/search?query=x'), null);
});

test('parseLength reads seconds and clock times', () => {
  assert.equal(archive.parseLength('1320.53'), 1321);
  assert.equal(archive.parseLength(90), 90);
  assert.equal(archive.parseLength('22:05'), 1325);
  assert.equal(archive.parseLength('1:02:03'), 3723);
  assert.equal(archive.parseLength('abc'), 0);
  assert.equal(archive.parseLength(null), 0);
  assert.equal(archive.parseLength(undefined), 0);
});

const FILES = [
  { name: 'ep1.avi', source: 'original', format: 'Audio Video Interleave', length: '1300' },
  { name: 'ep1.mp4', source: 'derivative', original: 'ep1.avi', format: 'h.264', length: '1300.2' },
  { name: 'ep1.ogv', source: 'derivative', original: 'ep1.avi', format: 'Ogg Video', length: '1300' },
  { name: 'ep10.mp4', source: 'original', format: 'h.264', length: '21:40' },
  { name: 'ep2.mp4', source: 'original', format: 'MPEG4', length: '1250' },
  { name: 'ep2.ia.mp4', source: 'derivative', original: 'ep2.mp4', format: 'h.264 IA', length: '1250' },
  { name: '__ia_thumb.jpg', source: 'original', format: 'Item Tile' },
  { name: 'some-item_meta.xml', source: 'metadata', format: 'Metadata' },
];

test('playableFiles: one MP4 per episode, the best one, in episode order', () => {
  const names = archive.playableFiles(FILES).map((f) => f.name);
  assert.deepEqual(names, ['ep1.mp4', 'ep2.ia.mp4', 'ep10.mp4'], 'ep2 before ep10, and the h.264 copy beats the plain MPEG4');
  assert.deepEqual(archive.playableFiles([]), []);
  assert.deepEqual(archive.playableFiles(null), []);
});

test('itemVideos turns an item into SurfArr videos', async () => {
  const meta = {
    metadata: { identifier: 'some-item', title: 'Some Show', description: '<p>All <b>episodes</b></p>', creator: ['Someone'], language: 'eng' },
    files: FILES,
  };
  const videos = await archive.itemVideos(meta, 'Some Show', filter);
  assert.equal(videos.length, 3);
  const [one, , ten] = videos;
  assert.equal(one.id, 'ia:some-item/ep1.mp4');
  assert.equal(one.duration, 1300);
  assert.equal(ten.duration, 1300, '21:40');
  assert.equal(one.thumbnailUrl, 'https://archive.org/services/img/some-item');
  assert.equal(one.uploader, 'Someone');
  assert.ok(!/[<>]/.test(one.description), 'HTML is stripped from the description');
  assert.ok(videos.every((v) => filter.mentionsShow(v.title, 'Some Show')), 'titles carry the show name for the content filter');
});
