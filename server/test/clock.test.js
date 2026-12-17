'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { stubDb, video } = require('./helpers');

const EPOCH = Date.UTC(2024, 0, 1);
stubDb({ startEpoch: EPOCH });

const { seededShuffle, buildSeed } = require('../src/channels/seededShuffle');
const clock = require('../src/channels/virtualClock');
const { isAirable, hasContent } = require('../src/channels/airable');

const DAY = 24 * 3600 * 1000;
const list = () => [video('a', 600), video('b', 1200), video('c', 300), video('d', 900), video('e', 1500)];
const channel = (id = 'ch-test', videos = list()) => ({ id, enabled: true, cachedVideos: videos });

test('seededShuffle is a permutation and repeatable', () => {
  const input = Array.from({ length: 50 }, (_, i) => i);
  const one = seededShuffle(input, 'seed-1');
  assert.deepEqual(one, seededShuffle(input, 'seed-1'));
  assert.notDeepEqual(one, seededShuffle(input, 'seed-2'));
  assert.deepEqual([...one].sort((a, b) => a - b), input);
  assert.deepEqual(input, Array.from({ length: 50 }, (_, i) => i), 'the input is left alone');
});

test('the seed changes once a day, per channel', () => {
  const t = EPOCH + 5 * DAY + 3600000;
  assert.equal(buildSeed('ch-a', t), buildSeed('ch-a', t + 3600000));
  assert.notEqual(buildSeed('ch-a', t), buildSeed('ch-a', t + DAY));
  assert.notEqual(buildSeed('ch-a', t), buildSeed('ch-b', t));
});

test('the playhead is where the clock says it is', () => {
  const ch = channel();
  const now = EPOCH + 3 * DAY + 1234567;
  const head = clock.getPlayheadForChannel(ch, now);
  const order = seededShuffle(clock.playableVideos(ch.cachedVideos), buildSeed(ch.id, now));
  const total = order.reduce((s, v) => s + v.duration * 1000, 0);
  let pos = (now - EPOCH) % total;
  let expected;
  for (const v of order) {
    if (pos < v.duration * 1000) {
      expected = { id: v.id, seek: Math.floor(pos / 1000) };
      break;
    }
    pos -= v.duration * 1000;
  }
  assert.equal(head.video.id, expected.id);
  assert.equal(head.seekSeconds, expected.seek);
});

test('everyone tuning in at the same moment gets the same answer', () => {
  const now = EPOCH + 9 * DAY + 4242;
  const a = clock.getPlayheadForChannel(channel('ch-same'), now);
  const b = clock.getPlayheadForChannel(channel('ch-same'), now);
  assert.equal(a.video.id, b.video.id);
  assert.equal(a.seekSeconds, b.seekSeconds);
});

test('a new video list is picked up straight away', () => {
  const ch = channel('ch-swap');
  const now = EPOCH + DAY;
  clock.getPlayheadForChannel(ch, now);
  ch.cachedVideos = [video('only', 100)]; // what a sync does
  assert.equal(clock.getPlayheadForChannel(ch, now).video.id, 'only');
  ch.cachedVideos.push(video('second', 100)); // same array, longer
  const ids = new Set(clock.getUpcomingQueue(ch, now, 2).map((q) => q.video.id));
  assert.deepEqual([...ids].sort(), ['only', 'second']);
});

test('a video marked dead while streaming drops out of the schedule', () => {
  const ch = channel('ch-dead');
  const now = EPOCH + 2 * DAY;
  const first = clock.getPlayheadForChannel(ch, now).video;
  first.isDead = true;
  for (let i = 0; i < 50; i++) {
    assert.notEqual(clock.getPlayheadForChannel(ch, now + i * 60000).video.id, first.id);
  }
});

test('videos with no duration, no id or marked dead are never scheduled', () => {
  const ch = channel('ch-filter', [video('ok', 60), video('nodur', 0), video('dead', 60, { isDead: true }), { title: 'no id', duration: 60 }]);
  for (let i = 0; i < 20; i++) assert.equal(clock.getPlayheadForChannel(ch, EPOCH + i * 1000000).video.id, 'ok');
  assert.equal(clock.getPlayheadForChannel(channel('ch-empty', []), EPOCH + 1), null);
  assert.equal(clock.getPlayheadForChannel(channel('ch-none', [video('x', 0)]), EPOCH + 1), null);
  assert.equal(clock.getPlayheadForChannel(channel('ch-past'), EPOCH - 1), null, 'before the epoch');
});

test('the upcoming queue starts mid-video and wraps round', () => {
  const ch = channel('ch-queue');
  const now = EPOCH + 4 * DAY + 100000;
  const queue = clock.getUpcomingQueue(ch, now, 12);
  assert.equal(queue.length, 12);
  assert.equal(queue[0].seekSeconds, clock.getPlayheadForChannel(ch, now).seekSeconds);
  assert.ok(queue.slice(1).every((q) => q.seekSeconds === 0));
  assert.equal(queue[5].video.id, queue[0].video.id, 'five videos, so the sixth is the first again');
  assert.deepEqual(clock.getUpcomingQueue(channel('ch-q-empty', []), now, 5), []);
});

test('isAirable: one rule for the lineup, the M3U and the guide', () => {
  assert.equal(isAirable(channel()), true);
  assert.equal(isAirable({ ...channel(), enabled: false }), false);
  assert.equal(isAirable({ enabled: true, cachedVideos: [] }), false);
  assert.equal(isAirable({ enabled: true, isLive: true, liveVideoId: 'abc', cachedVideos: [] }), true);
  assert.equal(isAirable({ enabled: true, isLive: true, cachedVideos: [video('x', 0)] }), false, 'a live channel needs its stream id');
  assert.equal(isAirable({ enabled: true, isLive: true, isIptv: true, streamUrls: [{ url: 'http://a/b' }] }), true);
  assert.equal(isAirable({ enabled: true, isLive: true, isIptv: true, streamUrls: [] }), false);
  assert.equal(isAirable(null), false);
  assert.equal(hasContent({ enabled: false, cachedVideos: [video('x', 1)] }), true);
});
