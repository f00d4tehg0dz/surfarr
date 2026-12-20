'use strict';

// Broken-video reports and the nightly dead-link cleanup.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { stubDb, quiet } = require('./helpers');

const db = stubDb({ reports: [], channels: [] });
const ytdlp = require('../src/streaming/ytdlp');
const reportRoute = require('../src/reports/reportRoute');
const { runCleanup } = require('../src/reports/cleanup');
const { batchValidate } = require('../src/reports/validator');

// What "YouTube" says about each video: true = still there
const alive = new Map();
const asked = [];
const realValidate = ytdlp.validateVideo;
test.before(() => {
  ytdlp.validateVideo = async (id) => {
    asked.push(id);
    if (alive.get(id) === 'throw') throw new Error('yt-dlp fell over');
    return alive.get(id) !== false;
  };
});
test.after(() => {
  ytdlp.validateVideo = realValidate;
});

let server;
let base;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/reports', reportRoute);
  await new Promise((r) => {
    server = app.listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${server.address().port}/api/reports`;
});
test.after(async () => {
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
});
test.beforeEach(() => {
  db.data.reports = [];
  db.data.channels = [];
  alive.clear();
  asked.length = 0;
});

const call = async (method, url = '', body) => {
  const res = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
};
const vid = (id, extra = {}) => ({ id, title: id, duration: 600, ...extra });

test('only real video ids can be reported', () => {
  const { isVideoId } = reportRoute;
  for (const id of ['dQw4w9WgXcQ', 'a-b_c-d_e-f', 'ia:some.item_1/Episode 01.mp4']) assert.equal(isVideoId(id), true, id);
  for (const id of ['', 'short', 'twelve-chars', 'dQw4w9WgXc!', 'iptv:ch-iptv-tv-one', 'ia:', 'ia:item', 'ia:/file.mp4', '--exec=rm -rf', 'aaaaaaaaaaa\n--flag', 'x'.repeat(500), 42, null, ['dQw4w9WgXcQ'], { id: 1 }]) {
    assert.equal(isVideoId(id), false, JSON.stringify(id));
  }
});

test('a report is checked straight away and filed', async () => {
  const live = await call('POST', '', { videoId: 'aaaaaaaaaaa', channelId: 'ch-80s-cartoons', reason: '  black\nscreen  ' });
  assert.equal(live.status, 200);
  assert.equal(live.data.report.status, 'pending', 'still on YouTube: wait for the nightly check');
  assert.equal(live.data.report.reason, 'black screen');
  assert.equal(live.data.report.channelId, 'ch-80s-cartoons');
  assert.match(live.data.report.reportedAt, /^\d{4}-\d\d-\d\dT/);

  alive.set('bbbbbbbbbbb', false);
  assert.equal((await call('POST', '', { videoId: 'bbbbbbbbbbb' })).data.report.status, 'confirmed-dead');

  alive.set('ccccccccccc', 'throw');
  assert.equal((await call('POST', '', { videoId: 'ccccccccccc' })).data.report.status, 'pending', 'a check that fails says nothing about the video');

  // Reporting the same video twice does not file it twice
  const again = await call('POST', '', { videoId: 'aaaaaaaaaaa' });
  assert.equal(again.data.message, 'Already reported');
  assert.equal(db.data.reports.length, 3);
  assert.deepEqual(asked, ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']);
});

test('junk is refused before it reaches yt-dlp', async () => {
  for (const body of [{}, { videoId: '' }, { videoId: 'iptv:ch-iptv-tv-one' }, { videoId: '--exec=touch /tmp/x' }, { videoId: ['aaaaaaaaaaa'] }, { videoId: { $ne: null } }]) {
    const r = await call('POST', '', body);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  assert.deepEqual(asked, []);
  assert.equal(db.data.reports.length, 0);
  // Long text is cut, odd types are dropped
  const r = await call('POST', '', { videoId: 'aaaaaaaaaaa', reason: 'x'.repeat(5000), channelId: { a: 1 } });
  assert.equal(r.data.report.reason.length, 500);
  assert.equal(r.data.report.channelId, null);
});

test('listing, filtering and dismissing', async () => {
  alive.set('bbbbbbbbbbb', false);
  await call('POST', '', { videoId: 'aaaaaaaaaaa' });
  await call('POST', '', { videoId: 'bbbbbbbbbbb' });
  assert.equal((await call('GET')).data.length, 2);
  assert.deepEqual((await call('GET', '?status=confirmed-dead')).data.map((r) => r.videoId), ['bbbbbbbbbbb']);
  assert.deepEqual((await call('DELETE', '/aaaaaaaaaaa')).data, { ok: true, removed: 1 });
  assert.deepEqual((await call('DELETE', '/aaaaaaaaaaa')).data, { ok: true, removed: 0 });
  assert.equal(db.data.reports.length, 1);
});

test('the list of reports cannot grow without end', async () => {
  const { MAX_REPORTS } = reportRoute;
  db.data.reports = Array.from({ length: MAX_REPORTS }, (_, i) => ({ id: `r${i}`, videoId: `old${String(i).padStart(8, '0')}`, status: i < 10 ? 'resolved' : 'pending', reportedAt: new Date().toISOString() }));
  await call('POST', '', { videoId: 'aaaaaaaaaaa' });
  assert.equal(db.data.reports.length, MAX_REPORTS);
  assert.equal(db.data.reports.filter((r) => r.status === 'resolved').length, 9, 'a settled one made room');
  assert.equal(db.data.reports.at(-1).videoId, 'aaaaaaaaaaa');
  // Nothing settled left to drop: the oldest goes
  db.data.reports = Array.from({ length: MAX_REPORTS }, (_, i) => ({ id: `r${i}`, videoId: `old${String(i).padStart(8, '0')}`, status: 'pending' }));
  await call('POST', '', { videoId: 'bbbbbbbbbbb' });
  assert.equal(db.data.reports.length, MAX_REPORTS);
  assert.equal(db.data.reports[0].id, 'r1');
});

test('cleanup takes dead videos off every channel and settles their reports', async () => {
  db.data.channels = [
    { id: 'one', cachedVideos: [vid('deadvideo01'), vid('alivevideo1'), vid('keepvideo01')] },
    { id: 'two', cachedVideos: [vid('deadvideo01'), vid('keepvideo02')] },
  ];
  db.data.reports = [
    { id: 'a', videoId: 'deadvideo01', status: 'confirmed-dead', reportedAt: new Date().toISOString() },
    { id: 'b', videoId: 'deadvideo01', status: 'pending', reportedAt: new Date().toISOString() },
    { id: 'c', videoId: 'alivevideo1', status: 'pending', reportedAt: new Date().toISOString() },
    { id: 'd', videoId: 'keepvideo01', status: 'resolved', reportedAt: new Date().toISOString() },
  ];
  alive.set('deadvideo01', false);
  const q = quiet();
  let result;
  try {
    result = await runCleanup();
  } finally {
    q.restore();
  }
  assert.deepEqual(result, { checkedCount: 2, removedCount: 2 });
  assert.deepEqual(db.data.channels.map((c) => c.cachedVideos.map((v) => v.id)), [['alivevideo1', 'keepvideo01'], ['keepvideo02']]);
  assert.deepEqual(db.data.reports.map((r) => r.status), ['resolved', 'resolved', 'dismissed-alive', 'resolved']);
  assert.match(db.data.reports[0].settledAt, /^\d{4}-/);
  assert.deepEqual(asked.sort(), ['alivevideo1', 'deadvideo01'], 'each video is checked once, settled reports not at all');
  assert.equal(db.writes > 0, true);
});

test('cleanup re-checks videos flagged dead, and counts each of them once', async () => {
  db.data.channels = [
    { id: 'one', cachedVideos: [vid('flagdead001', { isDead: true }), vid('flagalive01', { isDead: true }), vid('fine0000001')] },
    { id: 'two', cachedVideos: [vid('flagdead001', { isDead: true })] },
    { id: 'three', cachedVideos: [vid('fine0000002')] },
  ];
  alive.set('flagdead001', false);
  const q = quiet();
  let result;
  try {
    result = await runCleanup();
  } finally {
    q.restore();
  }
  assert.deepEqual(result, { checkedCount: 2, removedCount: 2 }, 'two videos checked, however many channels there are');
  assert.deepEqual(db.data.channels.map((c) => c.cachedVideos.map((v) => v.id)), [['flagalive01', 'fine0000001'], [], ['fine0000002']]);
});

test('cleanup drops settled reports after a month and keeps the open ones', async () => {
  const days = (n) => new Date(Date.now() - n * 86400000).toISOString();
  db.data.reports = [
    { id: 'old-resolved', videoId: 'v1', status: 'resolved', reportedAt: days(90), settledAt: days(40) },
    { id: 'old-dismissed', videoId: 'v2', status: 'dismissed-alive', reportedAt: days(45) },
    { id: 'new-resolved', videoId: 'v3', status: 'resolved', reportedAt: days(60), settledAt: days(3) },
    { id: 'no-date', videoId: 'v4', status: 'resolved' },
  ];
  const q = quiet();
  try {
    await runCleanup();
  } finally {
    q.restore();
  }
  assert.deepEqual(db.data.reports.map((r) => r.id), ['new-resolved']);
});

test('batchValidate asks about each video in turn', async () => {
  alive.set('bbbbbbbbbbb', false);
  const result = await batchValidate(['aaaaaaaaaaa', 'bbbbbbbbbbb'], 1);
  assert.deepEqual([...result], [['aaaaaaaaaaa', true], ['bbbbbbbbbbb', false]]);
});
