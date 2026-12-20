// Where a video comes from (YouTube, the Internet Archive, an IPTV channel)
// and the addresses the player and the thumbnails use for each.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isIptvId, iptvStreamUrl, isArchiveId, archiveFileUrl, archiveThumbUrl, youtubeEmbedUrl } from '../src/components/shared/media.js';
import { thumb, fmtMins, progress } from '../src/components/shared/thumb.js';

test('telling the three kinds of video id apart', () => {
  assert.equal(isIptvId('iptv:ch-iptv-tv-one'), true);
  assert.equal(isArchiveId('ia:item/file.mp4'), true);
  for (const id of ['dQw4w9WgXcQ', '', null, undefined, 42]) {
    assert.equal(isIptvId(id), false, String(id));
    assert.equal(isArchiveId(id), false, String(id));
  }
});

test('an IPTV channel plays from this server, as MP4', () => {
  assert.equal(iptvStreamUrl('iptv:ch-iptv-tv-one'), '/stream/ch-iptv-tv-one?format=mp4');
  assert.equal(iptvStreamUrl('iptv:ch iptv/odd?id'), '/stream/ch%20iptv%2Fodd%3Fid?format=mp4', 'an odd id cannot change the address');
});

test('Internet Archive files and thumbnails', () => {
  assert.equal(archiveFileUrl('ia:some.item/Season 1/Ep #1 100%.mp4'), 'https://archive.org/download/some.item/Season%201/Ep%20%231%20100%25.mp4', 'folders stay folders, everything else is escaped');
  assert.equal(archiveThumbUrl('ia:some.item/file.mp4'), 'https://archive.org/services/img/some.item');
  for (const bad of ['dQw4w9WgXcQ', 'ia:', 'ia:noslash', 'ia:/file.mp4', null]) {
    assert.equal(archiveFileUrl(bad), null, String(bad));
    assert.equal(archiveThumbUrl(bad), null, String(bad));
  }
});

test('the YouTube player address', () => {
  const url = new URL(youtubeEmbedUrl('dQw4w9WgXcQ', 754.9));
  assert.equal(url.pathname, '/embed/dQw4w9WgXcQ');
  assert.equal(url.searchParams.get('start'), '754', 'whole seconds');
  assert.equal(url.searchParams.get('autoplay'), '1');
  assert.equal(url.searchParams.get('controls'), '1');
  const tv = new URL(youtubeEmbedUrl('dQw4w9WgXcQ', undefined, false));
  assert.equal(tv.searchParams.get('start'), '0');
  assert.equal(tv.searchParams.get('controls'), '0');
  assert.equal(tv.searchParams.get('disablekb'), '1', 'the TV view is not for scrubbing');
});

test('thumbnails by kind', () => {
  assert.equal(thumb('dQw4w9WgXcQ'), 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  assert.equal(thumb('dQw4w9WgXcQ', 'mqdefault'), 'https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg');
  assert.equal(thumb('ia:some.item/file.mp4'), 'https://archive.org/services/img/some.item');
  assert.equal(thumb('iptv:ch-iptv-tv-one'), null, 'a live channel has no still');
  assert.equal(thumb(''), null);
  assert.equal(thumb(undefined), null);
});

test('durations and progress', () => {
  assert.equal(fmtMins(0), '');
  assert.equal(fmtMins(-5), '');
  assert.equal(fmtMins(undefined), '');
  assert.equal(fmtMins(29), '0m');
  assert.equal(fmtMins(1500), '25m');
  assert.equal(fmtMins(3600), '1h 0m');
  assert.equal(fmtMins(5430), '1h 31m');
  assert.equal(progress({ seekSeconds: 300, duration: 1200 }), 25);
  assert.equal(progress({ seekSeconds: 5000, duration: 1200 }), 100, 'never past the end');
  assert.equal(progress({ seekSeconds: -5, duration: 1200 }), 0);
  assert.equal(progress({ seekSeconds: 10, duration: 0 }), 0, 'a live channel has no length');
  assert.equal(progress(null), 0);
});
