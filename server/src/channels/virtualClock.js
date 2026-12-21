'use strict';

// For any channel at any point in time it answers:
//   "Which video is playing right now, and how many seconds in?"
// and, from the same sums, "what is on between these two times?" (the guide).
//
// How it works:
//   1. START_EPOCH is a fixed Unix ms timestamp stored in LowDB (set on first
//      boot). Every channel shares this reference point.
//   2. A channel plays its whole list through, then starts again: one pass is
//      a "cycle". cycle = floor((time - START_EPOCH) / length of the list).
//   3. The list is shuffled once per cycle, seeded with the channel and the
//      cycle's number. So the order is new each time round, and it only ever
//      changes at the moment the last video of a pass has finished. With the
//      channel's Shuffle switched off it is played in the order it is listed.
//
// It used to be shuffled per calendar day instead. At 00:00 UTC (7 pm in New
// York) the order changed under a position that was still counted the old
// way, so every channel cut from the middle of one video to the middle of
// another, and the guide, laid out with the old order, was wrong from then on.

const { seededShuffle } = require('./seededShuffle');

// Videos that take part in the schedule. Dead videos are excluded so the EPG
// and the stream agree, and so a dead video never lands in the queue.
function playableVideos(videos) {
  return (videos || []).filter((v) => v && v.id && v.duration > 0 && !v.isDead);
}

// Get the start epoch from LowDB (avoids circular dependency at require time)
// Looked up once: a require() here runs on every playhead request (each
// dashboard poll asks for every channel), and module resolution is far more
// work than the shuffle below.
let getDb = null;
function getStartEpoch() {
  if (!getDb) getDb = require('../db/lowdb').getDb;
  return getDb().data.startEpoch || 0;
}

const cycleSeed = (channelId, cycle) => `${channelId}-c${cycle}`;

// The order a channel plays its list in on one pass. The same inputs always
// give the same order: the guide and the stream both come through here.
function orderForCycle(channel, valid, cycle) {
  // Shuffle switched off: the list as it is, every time round
  if (channel.settings && channel.settings.shuffle === false) return valid;
  const channelId = channel.id;
  const order = seededShuffle(valid, cycleSeed(channelId, cycle));
  // Don't open a pass with the video the last one closed on. Only the first
  // two places are touched, so the video a pass closes on is always the
  // shuffle's own last one, and this needs no further looking back.
  if (order.length >= 3 && cycle > 0) {
    const before = seededShuffle(valid, cycleSeed(channelId, cycle - 1));
    if (before[before.length - 1].id === order[0].id) [order[0], order[1]] = [order[1], order[0]];
  }
  return order;
}

// Where a channel is at a moment: which pass, in what order, and how far in.
function locate(channel, time) {
  const valid = playableVideos(channel && channel.cachedVideos);
  if (!valid.length) return null;
  const startEpoch = getStartEpoch();
  if (!startEpoch) return null;
  const totalMs = valid.reduce((sum, v) => sum + v.duration * 1000, 0);
  if (totalMs <= 0) return null;
  const elapsed = time - startEpoch;
  if (elapsed < 0) return null;

  const cycle = Math.floor(elapsed / totalMs);
  const order = orderForCycle(channel, valid, cycle);
  const posInCycle = elapsed - cycle * totalMs;
  let acc = 0;
  for (let i = 0; i < order.length; i++) {
    const durMs = order[i].duration * 1000;
    if (posInCycle < acc + durMs) {
      return { valid, cycle, order, index: i, startedAt: startEpoch + cycle * totalMs + acc, offsetMs: posInCycle - acc };
    }
    acc += durMs;
  }
  return { valid, cycle, order, index: 0, startedAt: startEpoch + cycle * totalMs, offsetMs: 0 };
}

/**
 * Returns the current playhead state for a channel.
 *
 * @param {object} channel — LowDB channel object with cachedVideos[]
 * @param {number} [targetTime] — Unix ms timestamp (defaults to now)
 * @returns {{ video, seekSeconds, videoIndex, shuffledList, startedAt, cycle } | null}
 */
function getPlayheadForChannel(channel, targetTime) {
  const now = targetTime !== undefined ? targetTime : Date.now();
  const at = locate(channel, now);
  if (!at) return null;
  return {
    video: at.order[at.index],
    seekSeconds: Math.floor(at.offsetMs / 1000),
    videoIndex: at.index,
    shuffledList: at.order,
    startedAt: at.startedAt,
    cycle: at.cycle,
  };
}

// Walks the schedule forward from a moment, one video at a time, through as
// many passes as it takes. Each step: { video, start, stop, seekSeconds }.
function* walk(channel, time) {
  const at = locate(channel, time);
  if (!at) return;
  let { cycle, order, index } = at;
  let start = at.startedAt;
  let seekSeconds = Math.floor(at.offsetMs / 1000);
  for (;;) {
    const video = order[index];
    const stop = start + video.duration * 1000;
    yield { video, start, stop, seekSeconds };
    seekSeconds = 0;
    start = stop;
    index++;
    if (index >= order.length) {
      cycle++;
      order = orderForCycle(channel, at.valid, cycle);
      index = 0;
    }
  }
}

/**
 * Returns the upcoming program queue for a channel starting at targetTime.
 * Used to build the playback queue in streamManager.
 *
 * @param {object} channel
 * @param {number} [targetTime]
 * @param {number} [count] — how many upcoming videos to return
 * @returns {Array<{ video, seekSeconds, start, stop }>}
 */
function getUpcomingQueue(channel, targetTime, count) {
  count = count || 10;
  const now = targetTime !== undefined ? targetTime : Date.now();
  const queue = [];
  for (const step of walk(channel, now)) {
    queue.push(step);
    if (queue.length >= count) break;
  }
  return queue;
}

/**
 * What is on between two moments: the guide. The first entry is the video
 * already playing at `from`, with its real start time.
 *
 * @returns {Array<{ video, start, stop }>}
 */
function getSchedule(channel, from, to) {
  const out = [];
  for (const step of walk(channel, from)) {
    if (step.start >= to) break;
    out.push({ video: step.video, start: step.start, stop: step.stop });
    if (out.length >= 5000) break; // a list of one-second clips can't fill memory
  }
  return out;
}

module.exports = { getPlayheadForChannel, getUpcomingQueue, getSchedule, playableVideos, orderForCycle, cycleSeed };
