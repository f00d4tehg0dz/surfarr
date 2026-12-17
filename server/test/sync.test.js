'use strict';

// The sync job's new parts: break lists and IPTV refresh, with yt-dlp and
// archive.org replaced by stand-ins.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { stubDb, tmpDir, quiet } = require('./helpers');

const dir = tmpDir();
process.env.PLUGINS_DIR = dir;
process.env.COMMERCIALS_YAML = 'all-ads.yaml';
process.env.BUMPERS_YAML = 'all-idents.yaml, missing.yaml';
process.env.REMOTE_API_URL = '';

const db = stubDb({ channels: [] });
const ytdlp = require('../src/streaming/ytdlp');
const archive = require('../src/content/archive');
const sync = require('../src/jobs/dailySync');
const scheduler = require('../src/jobs/scheduler');

const write = (name, body) => fs.writeFileSync(path.join(dir, name), typeof body === 'string' ? body : JSON.stringify(body));

const LISTS = {
  'https://www.youtube.com/playlist?list=PLads': [
    { id: 'ad000000001', title: 'Toy commercial 1994', duration: 30, uploader: 'Ads' },
    { id: 'ad000000002', title: 'Cereal commercial 1991', duration: 15, uploader: 'Ads' },
    { id: 'react000001', title: 'Reacting to 90s commercials', duration: 900, uploader: 'Ads' },
  ],
  'https://www.youtube.com/playlist?list=PLidents': [{ id: 'id000000001', title: 'MTV Ident 2000', duration: 9, uploader: 'Idents' }],
  'https://archive.org/details/soda-ads': [{ id: 'ia:soda-ads/one.mp4', title: 'Soda ad', duration: 31, uploader: 'Internet Archive' }],
};
const asked = [];
ytdlp.listPlaylist = async (url) => {
  asked.push(url);
  if (!LISTS[url]) throw new Error('playlist not found');
  return LISTS[url];
};
archive.listArchive = async (url) => {
  asked.push(url);
  return LISTS[url];
};

async function silently(fn) {
  const q = quiet();
  try {
    return await fn();
  } finally {
    q.restore();
  }
}

test.beforeEach(() => {
  asked.length = 0;
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true });
  db.data.channels = [];
  delete db.data.iptv;
  delete db.data.breakPool;
});

test('issue #13: a plugin channel\'s lists become its break pool', async () => {
  const channel = {
    id: 'ch-plugin-mtv', name: 'MTV', isPlugin: true,
    pluginConfig: {
      breakSources: {
        commercials: [
          { showName: 'Toys commercials', url: 'https://www.youtube.com/playlist?list=PLads' },
          { showName: 'Soda ads', url: 'https://archive.org/details/soda-ads' },
        ],
        bumpers: [{ showName: 'MTV Ident', url: 'https://www.youtube.com/playlist?list=PLidents' }],
      },
    },
  };
  await silently(() => sync.syncBreakPool(channel));
  assert.deepEqual(channel.breakPool.commercials.map((v) => v.id), ['ad000000001', 'ad000000002', 'ia:soda-ads/one.mp4'], 'YouTube and archive.org, and the reaction video is filtered out');
  assert.deepEqual(channel.breakPool.bumpers, [{ id: 'id000000001', title: 'MTV Ident 2000', duration: 9 }]);
  assert.equal(asked.length, 3);
});

test('issue #13: taking the lists out of the plugin removes the pool', async () => {
  const channel = { id: 'ch-plugin-x', name: 'X', isPlugin: true, pluginConfig: {}, breakPool: { commercials: [{ id: 'old', duration: 30 }], bumpers: [] } };
  await silently(() => sync.syncBreakPool(channel));
  assert.equal(channel.breakPool, undefined);
});

test('issue #13: COMMERCIALS_YAML and BUMPERS_YAML make a pool for every channel', async () => {
  write('all-ads.yaml', '1994 - Toys - https://www.youtube.com/playlist?list=PLads\n');
  write('all-idents.yaml', 'Idents - https://www.youtube.com/playlist?list=PLidents\n');
  await silently(() => sync.syncGlobalBreakPool(db));
  assert.deepEqual(db.data.breakPool.commercials.map((v) => v.id), ['ad000000001', 'ad000000002']);
  assert.deepEqual(db.data.breakPool.bumpers.map((v) => v.id), ['id000000001']);

  // The lists are deleted: the pool goes with them
  fs.rmSync(path.join(dir, 'all-ads.yaml'));
  fs.rmSync(path.join(dir, 'all-idents.yaml'));
  await silently(() => sync.syncGlobalBreakPool(db));
  assert.equal(db.data.breakPool, undefined);
});

test('issue #14: refreshIptv puts the playlist channels in the lineup and takes them out again', async () => {
  write('tv.m3u', '#EXTM3U\n#EXTINF:-1 tvg-id="one.tv" group-title="News",One\nhttps://a.example/one.m3u8\n#EXTINF:-1,Two\nhttps://a.example/two.ts\n');
  write('tv.json', { name: 'My TV', iptv: 'tv.m3u', channelNumberStart: 1000 });

  const first = await silently(() => sync.refreshIptv());
  assert.equal(first.report[0].ok, true);
  const iptv = () => db.data.channels.filter((c) => c.isIptv);
  assert.deepEqual(iptv().map((c) => [c.channelNumber, c.name]), [[1000, 'One'], [1001, 'Two']]);
  assert.ok(db.data.channels.length > 2, 'the ordinary channels are still there');
  assert.ok(db.writes > 0);

  // The user switches one off; the next refresh must not switch it back on
  iptv()[0].enabled = false;
  await silently(() => sync.refreshIptv());
  assert.equal(iptv()[0].enabled, false);
  assert.equal(iptv()[0].channelNumber, 1000);

  fs.rmSync(path.join(dir, 'tv.json'));
  const gone = await silently(() => sync.refreshIptv());
  assert.equal(gone.removed, 2);
  assert.equal(iptv().length, 0);

  const idle = await silently(() => sync.refreshIptv());
  assert.equal(idle.skipped, true, 'nothing to do when there are no IPTV sources');
});

test('the scheduler runs each job when it is due', () => {
  const at = (h, m) => new Date(2026, 0, 15, h, m);
  const due = (h, m) => scheduler._jobs.filter((j) => j.due(at(h, m))).map((j) => j.name);
  assert.deepEqual(due(3, 0), ['daily sync', 'EPG cache refresh']);
  assert.deepEqual(due(4, 0), ['dead-link cleanup', 'EPG cache refresh']);
  assert.deepEqual(due(6, 30), ['IPTV refresh']);
  assert.deepEqual(due(7, 30), []);
  assert.deepEqual(due(12, 30), ['IPTV refresh']);
  assert.deepEqual(due(12, 31), []);
  assert.equal(new Set(scheduler._jobs.map((j) => j.name)).size, scheduler._jobs.length);
});
