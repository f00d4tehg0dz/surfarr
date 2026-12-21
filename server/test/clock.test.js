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
  const valid = clock.playableVideos(ch.cachedVideos);
  const total = valid.reduce((s, v) => s + v.duration * 1000, 0);
  const cycle = Math.floor((now - EPOCH) / total);
  const order = clock.orderForCycle(ch, valid, cycle);
  assert.equal(head.cycle, cycle);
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
  assert.equal(head.startedAt, now - (now - EPOCH) % total + (((now - EPOCH) % total) - pos), 'and it knows when that video began');
});

// The bug this file exists to keep out: the order used to be reshuffled at
// 00:00 UTC (7 pm in New York) under a position counted the old way, so every
// channel cut from the middle of one video to the middle of another.
test('nothing happens at midnight: a video playing across it just keeps playing', () => {
  for (const id of ['ch-90s-cartoons', 'ch-80s-shows', 'ch-plugin-fox-kids']) {
    const ch = channel(id, Array.from({ length: 40 }, (_, i) => video(`v${i}`, 1200 + ((i * 97) % 900))));
    for (let day = 1; day <= 30; day++) {
      const midnight = EPOCH + day * DAY;
      const before = clock.getPlayheadForChannel(ch, midnight - 1000);
      const after = clock.getPlayheadForChannel(ch, midnight + 1000);
      if (after.seekSeconds >= 2) {
        assert.equal(after.video.id, before.video.id, `${id}, day ${day}`);
        assert.equal(after.seekSeconds, before.seekSeconds + 2);
      } else {
        assert.equal(after.startedAt > midnight - 1000, true, 'unless a video happened to end right then');
      }
    }
  }
});

test('time only ever moves forward through a video, second by second, for days', () => {
  const ch = channel('ch-steady', Array.from({ length: 12 }, (_, i) => video(`v${i}`, 300 + i * 61)));
  let last = clock.getPlayheadForChannel(ch, EPOCH + 5 * DAY);
  let changes = 0;
  for (let t = EPOCH + 5 * DAY + 30000; t < EPOCH + 8 * DAY; t += 30000) {
    const head = clock.getPlayheadForChannel(ch, t);
    if (head.startedAt === last.startedAt) {
      assert.equal(head.video.id, last.video.id);
      assert.equal(head.seekSeconds, last.seekSeconds + 30);
    } else {
      // A new video only ever begins when the one before it has run out
      assert.equal(head.startedAt, last.startedAt + last.video.duration * 1000);
      assert.ok(head.seekSeconds < 30);
      changes++;
    }
    last = head;
  }
  assert.ok(changes > 100);
});

test('the order changes only when the whole list has been played, and is new each time', () => {
  const ch = channel('ch-cycles', Array.from({ length: 10 }, (_, i) => video(`v${i}`, 600)));
  const total = 10 * 600 * 1000;
  const pass = (n) => clock.getUpcomingQueue(ch, EPOCH + n * total, 10).map((q) => q.video.id);
  const [one, two, three] = [pass(7), pass(8), pass(9)];
  for (const ids of [one, two, three]) assert.deepEqual([...ids].sort(), ch.cachedVideos.map((v) => v.id).sort(), 'every video once per pass');
  assert.notDeepEqual(one, two);
  assert.notDeepEqual(two, three);
  // Anywhere inside a pass the order is that pass's order
  for (let i = 0; i < 10; i++) assert.equal(clock.getPlayheadForChannel(ch, EPOCH + 8 * total + i * 600000 + 1).video.id, two[i]);
  // And the queue runs from one pass straight into the next one's order
  const across = clock.getUpcomingQueue(ch, EPOCH + 7 * total + 8 * 600000, 6).map((q) => q.video.id);
  assert.deepEqual(across, [...one.slice(8), ...two.slice(0, 4)]);
});

test('a pass never opens with the video the last one closed on', () => {
  for (const n of [3, 4, 5, 8]) {
    const ch = channel(`ch-repeat-${n}`, Array.from({ length: n }, (_, i) => video(`v${i}`, 100)));
    const ids = clock.getUpcomingQueue(ch, EPOCH, n * 400).map((q) => q.video.id);
    for (let i = 1; i < ids.length; i++) assert.notEqual(ids[i], ids[i - 1], `${n} videos, position ${i}`);
    // Still every video once per pass
    for (let p = 0; p < 400; p++) assert.equal(new Set(ids.slice(p * n, (p + 1) * n)).size, n);
  }
});

test('the guide is the same walk: back to back, no gaps, and it agrees with the playhead', () => {
  const ch = channel('ch-guide', Array.from({ length: 25 }, (_, i) => video(`v${i}`, 700 + ((i * 131) % 1500))));
  const from = EPOCH + 11 * DAY + 15 * 3600000; // made mid-afternoon…
  const to = from + 2 * DAY; // …and read for two days, across two midnights and several passes
  const guide = clock.getSchedule(ch, from, to);
  assert.ok(guide.length > 100);
  assert.ok(guide[0].start <= from && guide[0].stop > from, 'the first entry is what is already on, with its real start');
  assert.ok(guide.at(-1).start < to && guide.at(-1).stop >= to);
  for (let i = 1; i < guide.length; i++) assert.equal(guide[i].start, guide[i - 1].stop);
  for (const g of guide) assert.equal(g.stop - g.start, g.video.duration * 1000);
  // Whenever anyone tunes in during those two days, they get what the guide said
  for (let t = from; t < to; t += 7 * 60000 + 13000) {
    const head = clock.getPlayheadForChannel(ch, t);
    const listed = guide.find((g) => g.start <= t && t < g.stop);
    assert.equal(head.video.id, listed.video.id, new Date(t).toISOString());
    assert.equal(head.seekSeconds, Math.floor((t - listed.start) / 1000));
  }
  assert.deepEqual(clock.getSchedule(channel('ch-guide-empty', []), from, to), []);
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
  assert.equal(new Set(queue.slice(0, 12).map((q) => q.video.id)).size, 5, 'it goes round the five videos');
  for (let i = 1; i < queue.length; i++) assert.equal(queue[i].start, queue[i - 1].stop, 'each starts when the one before stops');
  assert.ok(queue[0].start <= now && now < queue[0].stop);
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

// The switch was saved and shown but never read: every channel was shuffled.
test('Shuffle switched off: the list plays in the order it is listed, every time round', () => {
  const ch = { ...channel('ch-in-order', Array.from({ length: 6 }, (_, i) => video(`ep${i + 1}`, 600))), settings: { shuffle: false } };
  const total = 6 * 600 * 1000;
  const ids = clock.getUpcomingQueue(ch, EPOCH + 41 * total, 14).map((q) => q.video.id);
  assert.deepEqual(ids, ['ep1', 'ep2', 'ep3', 'ep4', 'ep5', 'ep6', 'ep1', 'ep2', 'ep3', 'ep4', 'ep5', 'ep6', 'ep1', 'ep2']);
  assert.deepEqual([clock.getPlayheadForChannel(ch, EPOCH + 41 * total + 1500 * 1000).video.id, clock.getPlayheadForChannel(ch, EPOCH + 41 * total + 1500 * 1000).seekSeconds], ['ep3', 300]);
  // Switched on (or never set), it is shuffled as before
  const mixed = clock.getUpcomingQueue({ ...ch, settings: { shuffle: true } }, EPOCH + 41 * total, 6).map((q) => q.video.id);
  assert.notDeepEqual(mixed, ids.slice(0, 6));
  assert.deepEqual(clock.getUpcomingQueue({ ...ch, settings: undefined }, EPOCH + 41 * total, 6).map((q) => q.video.id), mixed);
});
