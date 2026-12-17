'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// Stand in for MongoDB: lineup.js only needs these two queries
const store = { rows: [], pluginIds: [], queries: 0 };
const mongoFile = require.resolve('../src/db/mongodb');
require.cache[mongoFile] = {
  id: mongoFile,
  filename: mongoFile,
  loaded: true,
  exports: {
    Video: { aggregate: async () => (store.queries++, store.rows) },
    PluginVideo: { distinct: async () => store.pluginIds },
  },
};

const config = require('../src/config');
const registry = require('../src/channels/disabled');
const lineup = require('../src/channels/lineup');
const { balancedSample, weekSeed, DEFAULT_LIMIT, MAX_LIMIT } = require('../src/content/sample');
const { validateQuery } = require('../src/middleware/errorHandler');

test('the grid is 7 decades by 13 categories, numbered 1 to 91', () => {
  assert.equal(registry.DECADES.length, 7);
  assert.equal(registry.CATEGORIES.length, 13);
  assert.equal(registry.channelNumberFor('60s', 'Shows'), 1);
  assert.equal(registry.channelNumberFor('20s', 'Talk TV'), 91);
  assert.equal(registry.channelNumberFor('90s', 'Cartoons'), 3 * 13 + 3);
  assert.equal(registry.channelNumberFor('30s', 'Shows'), null);
  assert.equal(registry.channelNumberFor('90s', 'Nope'), null);
  const numbers = registry.DECADES.flatMap((d) => registry.CATEGORIES.map((c) => registry.channelNumberFor(d, c)));
  assert.deepEqual(numbers, Array.from({ length: 91 }, (_, i) => i + 1));
});

test('standalone channels: unique numbers above the grid, found by id or slug', () => {
  const numbers = registry.STANDALONE_CHANNELS.map((c) => c.channelNumber);
  assert.equal(new Set(numbers).size, numbers.length);
  assert.ok(numbers.every((n) => n > 91));
  assert.equal(new Set(registry.STANDALONE_CHANNELS.map((c) => c.slug)).size, numbers.length);
  for (const c of registry.STANDALONE_CHANNELS) {
    assert.equal(c.id, `ch-${c.slug}`);
    assert.ok(registry.DECADES.includes(c.decade), `${c.slug} decade`);
    assert.ok(registry.CATEGORIES.includes(c.category), `${c.slug} category`);
    assert.equal(registry.findStandalone(c.slug), c);
    assert.equal(registry.findStandalone(c.id), c);
  }
  assert.equal(registry.findStandalone('nope'), null);
});

test('isDisabled follows the disabled list; an unknown channel is not "disabled"', () => {
  const [n] = [...registry.DISABLED_CHANNELS];
  const decade = registry.DECADES[Math.floor((n - 1) / 13)];
  const category = registry.CATEGORIES[(n - 1) % 13];
  assert.equal(registry.isDisabled(decade, category), true);
  assert.equal(registry.isDisabled('30s', 'Shows'), false);
  assert.ok([...registry.DISABLED_CHANNELS].every((x) => x >= 1 && x <= 91));
});

test('static mode: the built-in list, and no database query', async () => {
  config.gridMode = 'static';
  lineup.invalidate();
  store.queries = 0;
  const grid = await lineup.channelGrid();
  const enabled = 91 - registry.DISABLED_CHANNELS.size;
  assert.equal(grid.length, enabled + registry.STANDALONE_CHANNELS.length);
  assert.equal(store.queries, 0);
  assert.equal(new Set(grid.map((c) => c.channelNumber)).size, grid.length);
  assert.equal(new Set(grid.map((c) => c.id)).size, grid.length);
  const standalone = grid.filter((c) => c.isStandalone);
  assert.equal(standalone.length, registry.STANDALONE_CHANNELS.length);
  assert.ok(standalone.every((c) => c.standaloneSlug));
  const [n] = [...registry.DISABLED_CHANNELS];
  assert.equal(await lineup.isGridDisabled(registry.DECADES[Math.floor((n - 1) / 13)], registry.CATEGORIES[(n - 1) % 13]), true);
  assert.equal(lineup.isAuto(), false);
});

test('auto mode: a channel is on when it has videos', async () => {
  config.gridMode = 'auto';
  lineup.invalidate();
  store.queries = 0;
  const [n] = [...registry.DISABLED_CHANNELS];
  const offDecade = registry.DECADES[Math.floor((n - 1) / 13)];
  const offCategory = registry.CATEGORIES[(n - 1) % 13];
  store.rows = [
    { _id: { decade: '90s', category: 'Cartoons', standalone: null }, n: 40 },
    { _id: { decade: offDecade, category: offCategory, standalone: null }, n: 3 },
    { _id: { decade: '90s', category: 'Shows', standalone: 'mst3k' }, n: 12 },
  ];
  store.pluginIds = ['fox-kids', 'some-plugin'];
  try {
    const grid = await lineup.channelGrid();
    const ids = grid.map((c) => c.id).sort();
    assert.deepEqual(ids, ['ch-90s-cartoons', 'ch-90s-shows', `ch-${offDecade.toLowerCase()}-${offCategory.toLowerCase().replace(/[^a-z0-9]/g, '-')}`, 'ch-fox-kids', 'ch-mst3k'].sort());
    assert.equal(await lineup.isGridDisabled(offDecade, offCategory), false, 'the fixed disabled list does not apply');
    const allowed = await lineup.gridFilter();
    assert.equal(allowed(offDecade, offCategory), true);
    await lineup.channelGrid();
    assert.equal(store.queries, 1, 'the lookup is cached for a minute');
    lineup.invalidate();
    store.rows = [];
    store.pluginIds = [];
    assert.deepEqual(await lineup.channelGrid(), [], 'an empty database is an empty lineup');
  } finally {
    config.gridMode = 'static';
    lineup.invalidate();
  }
});

const vids = (show, n) => Array.from({ length: n }, (_, i) => ({ id: `${show}-${String(i).padStart(4, '0')}`, showName: show }));

test('balancedSample: everything when it fits, in a stable order', () => {
  const all = [...vids('b', 3), ...vids('a', 2)];
  const out = balancedSample(all, 10, 1);
  assert.deepEqual(out.map((v) => v.id), ['a-0000', 'a-0001', 'b-0000', 'b-0001', 'b-0002']);
  assert.equal(all[0].id, 'b-0000', 'the input is left alone');
});

test('balancedSample: one huge show cannot crowd out the small ones', () => {
  const all = [...vids('huge', 5000), ...vids('small', 20), ...vids('tiny', 5)];
  const out = balancedSample(all, 100, 42);
  assert.equal(out.length, 100);
  assert.equal(new Set(out.map((v) => v.id)).size, 100, 'no video twice');
  const count = (s) => out.filter((v) => v.showName === s).length;
  assert.equal(count('tiny'), 5, 'every video of a tiny show is in');
  assert.equal(count('small'), 20);
  assert.equal(count('huge'), 75);
});

test('balancedSample: the same seed gives the same sample', () => {
  const all = [...vids('x', 400), ...vids('y', 400)];
  const ids = (seed) => balancedSample(all, 50, seed).map((v) => v.id);
  assert.deepEqual(ids(7), ids(7));
  assert.notDeepEqual(ids(7), ids(8));
  assert.equal(weekSeed('90s|Cartoons'), weekSeed('90s|Cartoons'));
  assert.notEqual(weekSeed('90s|Cartoons'), weekSeed('80s|Cartoons'));
  assert.ok(DEFAULT_LIMIT <= MAX_LIMIT);
});

function run(schema, query) {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  let passed = false;
  validateQuery(schema)({ query }, res, () => { passed = true; });
  return { passed, status: res.statusCode, message: res.body && res.body.message };
}

test('validateQuery', () => {
  const schema = { decade: { required: true, enum: ['80s', '90s'] }, q: { maxLength: 5 } };
  assert.equal(run(schema, { decade: '90s' }).passed, true);
  assert.equal(run(schema, { decade: '90s', q: 'abc' }).passed, true);
  assert.equal(run(schema, {}).status, 400);
  assert.match(run(schema, {}).message, /decade/);
  assert.equal(run(schema, { decade: '70s' }).status, 400);
  assert.equal(run(schema, { decade: '90s', q: 'toolong' }).status, 400);
});

test('validateQuery refuses arrays and objects (?decade[$ne]=x)', () => {
  const schema = { decade: { required: true, enum: ['80s', '90s'] } };
  assert.equal(run(schema, { decade: ['80s', '90s'] }).status, 400);
  assert.equal(run(schema, { decade: { $ne: 'x' } }).status, 400);
  assert.equal(run({ q: {} }, { q: { $gt: '' } }).status, 400, 'even for a parameter with no other rules');
});
