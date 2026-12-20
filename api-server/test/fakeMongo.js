'use strict';

// A stand-in for the MongoDB models, good for the queries the routes make:
// find / findOne with plain values, $eq, $ne, $in, $nin and $or; select, sort,
// limit, lean; distinct; updateMany. Call install() BEFORE requiring anything
// that requires ../src/db/mongodb.

function matches(doc, filter) {
  return Object.entries(filter || {}).every(([key, cond]) => {
    if (key === '$or') return cond.some((f) => matches(doc, f));
    const value = doc[key];
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      return Object.entries(cond).every(([op, x]) => {
        if (op === '$eq') return value === x;
        if (op === '$ne') return value !== x;
        if (op === '$in') return x.includes(value);
        if (op === '$nin') return !x.includes(value);
        throw new Error(`fakeMongo: operator ${op} is not supported`);
      });
    }
    return value === cond;
  });
}

class Query {
  constructor(rows, one) {
    this.rows = rows;
    this.one = one;
  }
  select(fields) {
    const keep = String(fields).split(/\s+/).filter(Boolean);
    this.rows = this.rows.map((r) => Object.fromEntries(keep.filter((k) => r[k] !== undefined).map((k) => [k, r[k]])));
    return this;
  }
  sort(spec) {
    const keys = Object.entries(spec);
    this.rows = [...this.rows].sort((a, b) => {
      for (const [k, dir] of keys) {
        if (a[k] < b[k]) return -dir;
        if (a[k] > b[k]) return dir;
      }
      return 0;
    });
    return this;
  }
  limit(n) {
    this.rows = this.rows.slice(0, Math.abs(n));
    return this;
  }
  lean() {
    return this;
  }
  then(resolve, reject) {
    return Promise.resolve(this.one ? this.rows[0] || null : this.rows).then(resolve, reject);
  }
}

function model(name) {
  const m = {
    modelName: name,
    docs: [],
    aggregateResult: [],
    find: (filter) => new Query(m.docs.filter((d) => matches(d, filter)).map((d) => ({ ...d })), false),
    findOne: (filter) => new Query(m.docs.filter((d) => matches(d, filter)).map((d) => ({ ...d })), true),
    distinct: async (field, filter) => [...new Set(m.docs.filter((d) => matches(d, filter)).map((d) => d[field]))],
    aggregate: async () => m.aggregateResult,
    countDocuments: async (filter) => m.docs.filter((d) => matches(d, filter)).length,
    updateMany: async (filter, update) => {
      const hit = m.docs.filter((d) => matches(d, filter));
      for (const d of hit) Object.assign(d, update.$set || {});
      return { modifiedCount: hit.length };
    },
    updateOne: async (filter, update) => {
      const d = m.docs.find((x) => matches(x, filter));
      if (d) Object.assign(d, update.$set || {});
      return { modifiedCount: d ? 1 : 0 };
    },
  };
  return m;
}

function install() {
  const file = require.resolve('../src/db/mongodb');
  const models = { Video: model('Video'), Playlist: model('Playlist'), PluginChannel: model('PluginChannel'), PluginVideo: model('PluginVideo'), LiveChannel: model('LiveChannel') };
  require.cache[file] = { id: file, filename: file, loaded: true, exports: { connectDb: async () => {}, ...models } };
  return models;
}

module.exports = { install, matches };
