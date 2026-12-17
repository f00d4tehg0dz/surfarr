'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { quiet } = require('./helpers');
const { planBreak, poolFor, wantsBreaks, buildPool, breakFilesFromConfig } = require('../src/streaming/breaks');

// A repeatable "random": cycles through the given values
const seq = (...values) => {
  let i = 0;
  return () => values[i++ % values.length];
};
const clip = (id, duration, extra = {}) => ({ id, duration, ...extra });
const kinds = (plan) => plan.map((p) => p.kind);

test('a break is bumper, commercials, bumper', () => {
  const pool = {
    commercials: [clip('c1', 30), clip('c2', 30), clip('c3', 30), clip('c4', 30)],
    bumpers: [clip('b1', 10), clip('b2', 10)],
  };
  const plan = planBreak(pool, { rand: seq(0.1, 0.7, 0.3), targetSeconds: 60 });
  assert.deepEqual(kinds(plan), ['bumper', 'commercial', 'commercial', 'bumper']);
  assert.notEqual(plan[0].video.id, plan[3].video.id, 'with two bumpers the break opens and closes on different ones');
  assert.equal(new Set(plan.filter((p) => p.kind === 'commercial').map((p) => p.video.id)).size, 2, 'no commercial twice in a break');
});

test('commercials fill the target length and stop at maxClips', () => {
  const pool = { commercials: Array.from({ length: 30 }, (_, i) => clip(`c${i}`, 15)) };
  assert.equal(planBreak(pool, { targetSeconds: 150 }).length, 8, 'ten would fit, but a break is capped at 8 clips');
  assert.equal(planBreak(pool, { targetSeconds: 60 }).length, 4);
  assert.equal(planBreak(pool, { targetSeconds: 150, maxClips: 3 }).length, 3);
  assert.equal(planBreak(pool, { targetSeconds: 0 }).length, 0, 'COMMERCIAL_BREAK_SECONDS=0 switches commercials off');
});

test('a clip with no known length counts as 30 seconds', () => {
  const pool = { commercials: [clip('a', 0), clip('b', 0), clip('c', 0), clip('d', 0)] };
  assert.equal(planBreak(pool, { targetSeconds: 60 }).length, 2);
});

test('compilations and dead clips are never picked', () => {
  const pool = {
    commercials: [clip('long', 2400), clip('dead', 30, { isDead: true }), clip('ok', 30)],
    bumpers: [clip('longbumper', 600)],
  };
  for (let i = 0; i < 20; i++) {
    const plan = planBreak(pool, { targetSeconds: 150 });
    assert.deepEqual(plan.map((p) => p.video.id), ['ok']);
  }
  assert.deepEqual(planBreak({ commercials: [clip('long', 2400)] }, { targetSeconds: 150 }), []);
});

test('bumpers only: one ident, not two back to back', () => {
  const plan = planBreak({ bumpers: [clip('b1', 10), clip('b2', 10)] }, { rand: seq(0) });
  assert.deepEqual(kinds(plan), ['bumper']);
});

test('one bumper brackets the break on both sides', () => {
  const plan = planBreak({ commercials: [clip('c', 30)], bumpers: [clip('b', 8)] }, { targetSeconds: 30 });
  assert.deepEqual(plan.map((p) => p.video.id), ['b', 'c', 'b']);
});

test('files from the commercials folder stand in when no list has commercials', () => {
  const localFiles = [{ path: '/commercials/a.mp4' }, { path: '/commercials/b.mp4' }];
  assert.deepEqual(planBreak(null, { localFiles }).map((p) => p.path), ['/commercials/a.mp4', '/commercials/b.mp4']);
  const withBumper = planBreak({ bumpers: [clip('b', 8)] }, { localFiles });
  assert.deepEqual(kinds(withBumper), ['bumper', 'local', 'local', 'bumper']);
  const listWins = planBreak({ commercials: [clip('c', 30)] }, { localFiles, targetSeconds: 30 });
  assert.deepEqual(kinds(listWins), ['commercial']);
});

test('nothing to play is an empty break', () => {
  assert.deepEqual(planBreak(null), []);
  assert.deepEqual(planBreak({}), []);
  assert.deepEqual(planBreak({ commercials: [], bumpers: [] }, { localFiles: [] }), []);
});

test('poolFor prefers the channel lists over the global ones', () => {
  const own = { commercials: [clip('own', 30)], bumpers: [] };
  const global = { commercials: [clip('global', 30)], bumpers: [] };
  const db = { data: { breakPool: global } };
  assert.equal(poolFor({ breakPool: own }, db), own);
  assert.equal(poolFor({}, db), global);
  assert.equal(poolFor({ breakPool: { commercials: [clip('x', 30, { isDead: true })] } }, db), global, 'an all-dead pool is no pool');
  assert.equal(poolFor({}, { data: {} }), null);
});

test('wantsBreaks follows the channel\'s commercials switch; live channels never have breaks', () => {
  assert.equal(wantsBreaks({ settings: { includeCommercials: true } }), true);
  assert.equal(wantsBreaks({ settings: { includeCommercials: false } }), false);
  assert.equal(wantsBreaks({ settings: { includeCommercials: false }, pluginConfig: { breaksEnabled: true } }), false, 'switched off in the dashboard stays off');
  assert.equal(wantsBreaks({ settings: {} }), false);
  assert.equal(wantsBreaks({}), false);
  assert.equal(wantsBreaks({ isLive: true, settings: { includeCommercials: true } }), false);
  assert.equal(wantsBreaks(null), false);
});

test('breakFilesFromConfig accepts every shape from the issue', () => {
  assert.deepEqual(breakFilesFromConfig({ commercials: ['commercials.yaml', 'another.yml'], bumpers: ['mtv-ident.yaml'] }), {
    commercials: ['commercials.yaml', 'another.yml'],
    bumpers: ['mtv-ident.yaml'],
  });
  assert.deepEqual(breakFilesFromConfig({ commercials: 'a.yaml, b.yaml', bumpers: 'idents.yaml' }), {
    commercials: ['a.yaml', 'b.yaml'],
    bumpers: ['idents.yaml'],
  });
  assert.deepEqual(
    breakFilesFromConfig({
      commercials: ['a.yaml'],
      breaks: [
        { type: 'bumpers', yamlFiles: ['mtv-ident.yaml'] },
        { type: 'commercials', yamlFiles: ['a.yaml', 'toys.yaml'] },
        { type: 'commercials', yamlFiles: ['off.yaml'], enabled: false },
        { type: 'mystery', yamlFiles: ['x.yaml'] },
      ],
    }),
    { commercials: ['a.yaml', 'toys.yaml'], bumpers: ['mtv-ident.yaml'] }
  );
  assert.deepEqual(breakFilesFromConfig({}), { commercials: [], bumpers: [] });
  assert.deepEqual(breakFilesFromConfig(null), { commercials: [], bumpers: [] });
});

test('buildPool expands the lists, filters by kind and removes duplicates', async () => {
  const seen = [];
  const deps = {
    list: async (url) => [
      { id: `${url}-1`, title: 'One', duration: '31' },
      { id: `${url}-2`, title: 'Two', duration: 12 },
      { id: 'shared', title: 'Shared', duration: 20 },
      { title: 'no id' },
    ],
    filter: (videos, category) => {
      seen.push(category);
      return videos;
    },
  };
  const pool = await buildPool(
    { commercials: [{ url: 'a', showName: 'A' }, { url: 'b', showName: 'B' }], bumpers: [{ url: 'i', showName: 'Idents' }] },
    null,
    deps
  );
  assert.deepEqual(pool.commercials.map((v) => v.id), ['a-1', 'a-2', 'shared', 'b-1', 'b-2']);
  assert.equal(pool.commercials[0].duration, 31);
  assert.deepEqual(pool.bumpers.map((v) => v.id), ['i-1', 'i-2', 'shared']);
  assert.deepEqual(seen, ['Commercials', 'Commercials', 'Bumpers']);
  assert.ok(pool.syncedAt);
});

test('buildPool keeps last time\'s clips when a list fails, and remembers dead ones', async () => {
  const previous = {
    commercials: [{ id: 'old-1', duration: 30 }, { id: 'a-1', duration: 30, isDead: true }],
    bumpers: [{ id: 'old-bumper', duration: 8 }],
  };
  const deps = {
    list: async (url) => {
      if (url === 'down') throw new Error('HTTP 429');
      return [{ id: `${url}-1`, duration: 30 }];
    },
    filter: (v) => v,
  };
  const q = quiet();
  let pool;
  try {
    pool = await buildPool({ commercials: [{ url: 'a' }, { url: 'down' }], bumpers: [{ url: 'i' }] }, previous, deps);
  } finally {
    q.restore();
  }
  assert.deepEqual(pool.commercials.map((v) => v.id), ['a-1', 'old-1']);
  assert.equal(pool.commercials[0].isDead, true, 'a clip that was found dead stays dead');
  assert.deepEqual(pool.bumpers.map((v) => v.id), ['i-1'], 'a list that answered replaces what was there');
  assert.ok(q.lines.some((l) => l.includes('HTTP 429')));
});
