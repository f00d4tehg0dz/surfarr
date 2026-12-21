'use strict';

// The public watch page works out what is on by itself, in the browser, with
// its own copy of the schedule maths. This holds it to the server's answer:
// same video, same second, for the same list and start time.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { stubDb, video } = require('./helpers');

const page = path.join(__dirname, '..', '..', 'landing', 'watch.html');
const hasPage = fs.existsSync(page);
const EPOCH = Date.UTC(2024, 0, 1);
stubDb({ startEpoch: EPOCH });
const clock = require('../src/channels/virtualClock');

test('the watch page and the server agree on what is on, to the second', { skip: hasPage ? false : 'this repo has no watch page' }, () => {
  const html = fs.readFileSync(page, 'utf8');
  const from = html.indexOf('function mulberry32');
  const to = html.indexOf('function slugify');
  assert.ok(from > 0 && to > from, 'the schedule functions are where they are expected');
  const sandbox = {};
  vm.runInNewContext(`${html.slice(from, to)}\nthis.getPlayhead = getPlayhead;`, sandbox);

  const DAY = 86400000;
  for (const [id, n] of [['ch-90s-cartoons', 40], ['ch-80s-shows', 3], ['ch-plugin-toonami', 7], ['ch-one', 1], ['ch-two', 2]]) {
    const videos = Array.from({ length: n }, (_, i) => video(`${id}-${i}`, 400 + ((i * 211) % 1700)));
    const ch = { id, cachedVideos: videos };
    let checked = 0;
    // Three weeks, every 37 minutes: many passes, many midnights
    for (let t = EPOCH + 300 * DAY; t < EPOCH + 321 * DAY; t += 37 * 60000 + 1000) {
      const server = clock.getPlayheadForChannel(ch, t);
      const web = sandbox.getPlayhead(id, videos, EPOCH, t);
      assert.equal(web.video.id, server.video.id, `${id} at ${new Date(t).toISOString()}`);
      assert.equal(web.seekSeconds, server.seekSeconds);
      // "Up next" is right as well, including when the next one opens a new pass
      assert.equal(web.next.id, clock.getUpcomingQueue(ch, t, 2)[1].video.id);
      checked++;
    }
    assert.ok(checked > 800);
    // Nothing jumps at midnight UTC on the page either
    for (let day = 301; day < 320; day++) {
      const a = sandbox.getPlayhead(id, videos, EPOCH, EPOCH + day * DAY - 1000);
      const b = sandbox.getPlayhead(id, videos, EPOCH, EPOCH + day * DAY + 1000);
      if (b.seekSeconds >= 2) assert.deepEqual([b.video.id, b.seekSeconds], [a.video.id, a.seekSeconds + 2]);
    }
  }
  assert.equal(sandbox.getPlayhead('x', [], EPOCH, EPOCH + 5), null);
  assert.equal(sandbox.getPlayhead('x', [video('a', 60)], EPOCH, EPOCH - 5), null);
});
