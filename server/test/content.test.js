'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const filter = require('../src/content/contentFilter');

const v = (id, title, duration, extra = {}) => ({ id, title, duration, uploader: 'Some Channel', ...extra });
const ids = (list) => list.map((x) => x.id).sort();

test('an episodic channel keeps episodes and drops clips', () => {
  const { kept, dropped } = filter.filterVideos(
    [v('ep', 'Doug S01E01 - Doug Bags a Neematoad', 1380), v('clip', 'Doug - funny moment', 45), v('short', 'Doug #shorts', 20)],
    { category: 'Cartoons', showName: 'Doug' }
  );
  assert.deepEqual(ids(kept), ['ep']);
  assert.deepEqual(ids(dropped), ['clip', 'short']);
  assert.ok(dropped.every((d) => d.filterReason), 'every dropped video says why');
});

test('reactions and reviews are not episodes', () => {
  const { kept } = filter.filterVideos(
    [v('ep', 'Doug S01E02 - Doug Can\'t Dance', 1380), v('react', 'Doug S01E02 REACTION!! first time watching', 1500), v('review', 'Why Doug Was Great - A Review', 1500)],
    { category: 'Cartoons', showName: 'Doug' }
  );
  assert.deepEqual(ids(kept), ['ep']);
});

test('short-form categories keep short videos', () => {
  const short = [v('mv', 'a-ha - Take On Me (Official Video)', 225), v('tiny', 'Station ident 1985', 20)];
  assert.deepEqual(ids(filter.filterVideos(short, { category: 'Music Videos' }).kept), ['mv', 'tiny']);
  assert.deepEqual(ids(filter.filterVideos(short, { category: 'Commercials' }).kept), ['mv', 'tiny']);
  assert.equal(filter.filterVideos(short, { category: 'Shows' }).kept.length, 0, 'the same videos on an episodic channel are all too short');
});

test('idents of a few seconds are kept as bumpers, a reaction video never is', () => {
  const { kept, dropped } = filter.filterVideos([v('ident', 'MTV Ident 2000', 8), v('react', 'Reacting to old MTV idents', 8)], { category: 'Bumpers' });
  assert.deepEqual(ids(kept), ['ident']);
  assert.deepEqual(ids(dropped), ['react']);
});

test('every profile has sane limits', () => {
  for (const [name, p] of Object.entries(filter.CATEGORY_PROFILES)) {
    assert.ok(p.minSeconds > 0, `${name} minSeconds`);
    assert.ok(p.maxSeconds > p.minSeconds, `${name} maxSeconds`);
  }
  for (const name of ['Commercials', 'Bumpers', 'Music Videos']) {
    assert.equal(filter.CATEGORY_PROFILES[name].shortForm, true, `${name} is short-form`);
  }
});

test('filterVideos copes with nothing', () => {
  const { kept, dropped } = filter.filterVideos([], { category: 'Shows' });
  assert.deepEqual(kept, []);
  assert.deepEqual(dropped, []);
});

// --- copies that must stay the same -----------------------------------------
//
// The content filter, the media-source helper and the archive.org reader each
// exist in the server and in the API (they ship as separate images). A fix in
// one that misses the other is a bug waiting for a sync, so compare them.

const root = path.resolve(__dirname, '..', '..');
const read = (rel) => {
  const file = path.join(root, rel);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null;
};
// The code must match. Comments (each copy says where its twin lives) and
// the require() paths may differ.
const withoutRequires = (text) =>
  text
    .split('\n')
    .filter((l) => !/require\(['"]\.\.?\//.test(l) && !/^\s*\/\//.test(l) && l.trim())
    .join('\n');

const COPIES = [
  ['server/src/content/contentFilter.js', ['api-server/src/content/contentFilter.js']],
  ['server/src/content/mediaSource.js', ['api-server/src/content/mediaSource.js']],
  ['server/src/content/archive.js', ['api-server/scripts/lib/archive.js', 'scripts/lib/archive.js']],
];

for (const [original, copies] of COPIES) {
  for (const copy of copies) {
    const a = read(original);
    const b = read(copy);
    test(`${copy} matches ${original}`, { skip: b === null ? 'not in this checkout' : false }, () => {
      assert.equal(withoutRequires(b), withoutRequires(a));
    });
  }
}
