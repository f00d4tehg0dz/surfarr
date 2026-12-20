'use strict';

// The Plugins page: browsing the repository, installing and uninstalling
// packs. And a check that the repository shipped in this repo hangs together.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { stubDb, tmpDir, serve, quiet } = require('./helpers');

const dir = tmpDir();
process.env.PLUGINS_DIR = dir;
process.env.REMOTE_API_URL = '';

// A pretend plugin repository, served the way GitHub serves the real one
const MANIFEST = {
  version: 1,
  plugins: [
    { id: 'test-pack', name: 'Test Pack', description: 'For the tests', channelNumber: 150, yamlFile: 'test-pack.yaml', configFile: 'test-pack.json', tags: ['test'] },
    { id: 'second-pack', name: 'Second Pack', channelNumber: 151, yamlFile: 'second-pack.yaml', configFile: 'second-pack.json' },
    { id: 'clash', name: 'Clash', channelNumber: 150, yamlFile: 'clash.yaml', configFile: 'clash.json' },
    { id: 'sneaky', name: 'Sneaky', channelNumber: 152, yamlFile: '../../etc/passwd', configFile: 'sneaky.json' },
    { id: 'hidden', name: 'Hidden', channelNumber: 153, yamlFile: 'hidden.yaml', configFile: '.env' },
    { id: 'gone', name: 'Gone', channelNumber: 154, yamlFile: 'gone.yaml', configFile: 'gone.json' },
    { id: 'huge', name: 'Huge', channelNumber: 155, yamlFile: 'huge.yaml', configFile: 'huge.json' },
  ],
};
const packConfig = (name, channelNumber, yamlFile) => JSON.stringify({ name, channelNumber, yamlFile, enabled: true, settings: { shuffle: true, includeCommercials: false } });
const FILES = {
  '/repo/manifest.json': JSON.stringify(MANIFEST),
  '/repo/test-pack.json': packConfig('Test Pack', 150, 'test-pack.yaml'),
  '/repo/test-pack.yaml': '1991 - Doug - https://www.youtube.com/playlist?list=PLxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n',
  '/repo/second-pack.json': packConfig('Second Pack', 151, 'second-pack.yaml'),
  '/repo/second-pack.yaml': '1992 - X-Men - https://www.youtube.com/playlist?list=PLyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy\n',
  '/repo/clash.json': packConfig('Clash', 150, 'clash.yaml'),
  '/repo/clash.yaml': '1990 - A - https://www.youtube.com/watch?v=aaaaaaaaaaa\n',
  '/repo/huge.json': packConfig('Huge', 155, 'huge.yaml'),
};
let hits = [];
let origin;
let manifestDown = false;

const db = stubDb({ channels: [], remoteConfig: null });
const dailySync = require('../src/jobs/dailySync');
const synced = [];
const realSyncChannel = dailySync.syncChannel;
dailySync.syncChannel = async (id) => {
  synced.push(id);
  return { count: 0, source: 'test' };
};

let server;
let base;
test.before(async () => {
  origin = await serve((req, res) => {
    hits.push(req.url);
    if (req.url === '/hop') { res.writeHead(302, { Location: '/repo/manifest.json' }); return res.end(); }
    if (req.url === '/repo/manifest.json' && manifestDown) { res.writeHead(503); return res.end(); }
    if (req.url === '/repo/huge.yaml') { res.writeHead(200); return res.end(Buffer.alloc(6 * 1024 * 1024, 0x61)); }
    if (FILES[req.url]) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(FILES[req.url]); }
    res.writeHead(404);
    return res.end('nope');
  });
  process.env.PLUGIN_REPO_URL = `${origin.url}/repo/`;
  const app = express();
  app.use(express.json());
  app.use('/api/plugins', require('../src/routes/pluginRepoRoute'));
  await new Promise((r) => {
    server = app.listen(0, '127.0.0.1', r);
  });
  base = `http://127.0.0.1:${server.address().port}/api/plugins`;
});
test.after(async () => {
  dailySync.syncChannel = realSyncChannel;
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  await origin.close();
});

const call = async (method, url, body) => {
  const q = quiet();
  try {
    const res = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  } finally {
    q.restore();
  }
};
const here = () => fs.readdirSync(dir).sort();

test('browsing the repository marks what is installed', async () => {
  const r = await call('GET', '/repo');
  assert.equal(r.status, 200);
  assert.equal(r.data.totalAvailable, MANIFEST.plugins.length);
  assert.equal(r.data.totalInstalled, 0);
  assert.equal(r.data.plugins[0].installed, false);
  assert.equal(r.data.plugins[0].description, 'For the tests');
});

test('installing a pack writes its two files, adds the channel and syncs it', async () => {
  const r = await call('POST', '/install', { pluginId: 'test-pack' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { success: true, plugin: { name: 'Test Pack', channelNumber: 150, configFile: 'test-pack.json' } });
  assert.deepEqual(here(), ['test-pack.json', 'test-pack.yaml']);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'test-pack.json'), 'utf8')).name, 'Test Pack');
  const ch = db.data.channels.find((c) => c.isPlugin && c.name === 'Test Pack');
  assert.ok(ch, 'the channel is in the lineup');
  assert.equal(ch.channelNumber, 150);
  assert.deepEqual(synced, [ch.id]);
  assert.equal(db.writes > 0, true);

  const repo = await call('GET', '/repo');
  assert.equal(repo.data.totalInstalled, 1);
  const installed = await call('GET', '/installed');
  assert.deepEqual(installed.data.map((p) => [p.name, p.channelNumber, p.configFile, p.enabled]), [['Test Pack', 150, 'test-pack.json', true]]);
});

test('an IPTV source in the plugins folder is not a plugin', async () => {
  // Same folder, different thing: it has its own tab in Settings
  fs.writeFileSync(path.join(dir, 'my-iptv.json'), JSON.stringify({ name: 'My IPTV', iptv: 'https://provider.example/list.m3u' }));
  fs.writeFileSync(path.join(dir, 'broken.json'), '{ not json');
  fs.writeFileSync(path.join(dir, 'list.json'), '[1, 2, 3]');
  try {
    const installed = await call('GET', '/installed');
    assert.deepEqual(installed.data.map((p) => p.name), ['Test Pack']);
    assert.equal((await call('GET', '/repo')).data.totalInstalled, 1);
    // …and can't be removed from the Plugins page either
    const r = await call('POST', '/uninstall', { pluginId: 'my-iptv' });
    assert.equal(r.status, 404);
    assert.ok(fs.existsSync(path.join(dir, 'my-iptv.json')), 'the IPTV source is still there');
  } finally {
    for (const f of ['my-iptv.json', 'broken.json', 'list.json']) fs.rmSync(path.join(dir, f), { force: true });
  }
});

test('install refuses what it should', async () => {
  assert.equal((await call('POST', '/install', {})).status, 400);
  assert.equal((await call('POST', '/install', { pluginId: { $ne: null } })).status, 400);
  assert.equal((await call('POST', '/install', { pluginId: 'no-such-pack' })).status, 404);
  const twice = await call('POST', '/install', { pluginId: 'test-pack' });
  assert.equal(twice.status, 409);
  assert.match(twice.data.error, /already installed/);
  const clash = await call('POST', '/install', { pluginId: 'clash' });
  assert.equal(clash.status, 409);
  assert.match(clash.data.error, /Channel number 150 is already in use/);
  // A manifest can't write outside the plugins folder, or write dot-files
  for (const id of ['sneaky', 'hidden']) {
    const r = await call('POST', '/install', { pluginId: id });
    assert.equal(r.status, 400, id);
    assert.match(r.data.error, /Invalid plugin file name/);
  }
  // A pack whose files are missing, or absurdly large, installs nothing
  const before = here();
  assert.equal((await call('POST', '/install', { pluginId: 'gone' })).status, 500);
  const huge = await call('POST', '/install', { pluginId: 'huge' });
  assert.equal(huge.status, 500);
  assert.deepEqual(here(), before, 'no half-installed pack left behind');
});

test('uninstalling removes the files and the channel', async () => {
  await call('POST', '/install', { pluginId: 'second-pack' });
  assert.deepEqual(here(), ['second-pack.json', 'second-pack.yaml', 'test-pack.json', 'test-pack.yaml']);
  const r = await call('POST', '/uninstall', { pluginId: 'test-pack' });
  assert.deepEqual(r.data, { success: true, plugin: { name: 'Test Pack' } });
  assert.deepEqual(here(), ['second-pack.json', 'second-pack.yaml']);
  assert.equal(db.data.channels.some((c) => c.name === 'Test Pack'), false);
  assert.equal(db.data.channels.some((c) => c.name === 'Second Pack'), true);
  assert.equal((await call('POST', '/uninstall', { pluginId: 'test-pack' })).status, 404);
  assert.equal((await call('POST', '/uninstall', {})).status, 400);
  assert.equal((await call('POST', '/uninstall', { pluginId: '../../etc/passwd' })).status, 404);
});

test('a pack you added by hand can be uninstalled by its file name, with its list', async () => {
  fs.writeFileSync(path.join(dir, 'homemade.json'), packConfig('Homemade', 160, 'homemade.yaml'));
  fs.writeFileSync(path.join(dir, 'homemade.yaml'), '1990 - A - https://www.youtube.com/watch?v=aaaaaaaaaaa\n');
  const r = await call('POST', '/uninstall', { pluginId: 'homemade' });
  assert.equal(r.status, 200);
  assert.deepEqual(here(), ['second-pack.json', 'second-pack.yaml']);
});

test('with the repository unreachable, the copy that ships with SurfArr is used', async () => {
  manifestDown = true;
  try {
    const r = await call('GET', '/repo');
    assert.equal(r.status, 200);
    const shipped = JSON.parse(fs.readFileSync(path.join(__dirname, '../../plugin-repo/manifest.json'), 'utf8'));
    assert.equal(r.data.totalAvailable, shipped.plugins.length);
    assert.ok(r.data.plugins.some((p) => p.id === 'classic-nickelodeon'));
  } finally {
    manifestDown = false;
  }
});

// --- the repository that ships in this repo -----------------------------------------

test('plugin-repo: every pack in the manifest has its files, and they hang together', () => {
  const repo = path.join(__dirname, '../../plugin-repo');
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'manifest.json'), 'utf8'));
  assert.ok(Array.isArray(manifest.plugins) && manifest.plugins.length > 0);
  const ids = new Set();
  const numbers = new Map();
  const names = new Set();
  const listed = new Set(['manifest.json']);
  for (const p of manifest.plugins) {
    assert.match(p.id, /^[a-z0-9][a-z0-9-]*$/, `id of ${p.name}`);
    assert.ok(!ids.has(p.id), `duplicate id ${p.id}`);
    ids.add(p.id);
    assert.ok(typeof p.name === 'string' && p.name.trim(), `${p.id} has a name`);
    assert.ok(!names.has(p.name), `duplicate name ${p.name}`);
    names.add(p.name);
    assert.ok(Number.isInteger(p.channelNumber) && p.channelNumber > 0, `${p.id} has a channel number`);
    assert.ok(!numbers.has(p.channelNumber), `${p.id} and ${numbers.get(p.channelNumber)} share channel ${p.channelNumber}`);
    numbers.set(p.channelNumber, p.id);
    for (const f of [p.configFile, p.yamlFile]) {
      assert.match(f, /^[\w.-]+$/, `${p.id}: ${f} is a plain file name`);
      assert.ok(!f.startsWith('.'), `${p.id}: ${f}`);
      assert.ok(fs.existsSync(path.join(repo, f)), `${p.id}: ${f} exists`);
      listed.add(f);
    }
    const cfg = JSON.parse(fs.readFileSync(path.join(repo, p.configFile), 'utf8'));
    assert.equal(cfg.name, p.name, `${p.id}: the config's name is the manifest's`);
    assert.equal(cfg.channelNumber, p.channelNumber, `${p.id}: the config's channel number is the manifest's`);
    assert.equal(path.basename(cfg.yamlFile), p.yamlFile, `${p.id}: the config points at the manifest's list`);
    // Every line of the list is a comment or "[year] - Show - address"
    const lines = fs.readFileSync(path.join(repo, p.yamlFile), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    assert.ok(lines.length > 0, `${p.id}: the list is not empty`);
    for (const line of lines) {
      assert.match(line, /https?:\/\/\S+$/, `${p.yamlFile}: "${line.slice(0, 60)}" ends in an address`);
      assert.match(line, /^(?:\d{4}\s+-\s+)?.+\s-\s+https?:\/\//, `${p.yamlFile}: "${line.slice(0, 60)}" names a show`);
    }
  }
  // Nothing in the folder the manifest doesn't know about
  const stray = fs.readdirSync(repo).filter((f) => /\.(json|ya?ml)$/.test(f) && !listed.has(f));
  assert.deepEqual(stray, [], 'files the manifest does not list');
});

// A line the sync can't make sense of is skipped without a word, and the show
// on it is simply missing from the channel. Two Fox Kids lines were like that.
test('plugin-repo: every line of every list is a source the sync can use', () => {
  const { parseArchiveUrl } = require('../src/content/archive');
  const { parseYamlFile } = require('../src/plugins/pluginLoader');
  const repoDir = path.join(__dirname, '..', '..', 'plugin-repo');
  const lists = fs.readdirSync(repoDir).filter((f) => /\.ya?ml$/.test(f));
  assert.ok(lists.length > 10);
  const unusable = [];
  let sources = 0;
  for (const file of lists) {
    const lines = fs.readFileSync(path.join(repoDir, file), 'utf8').split('\n');
    lines.forEach((raw, i) => {
      const line = raw.trim();
      if (!line || line.startsWith('#')) return;
      const url = (line.match(/https?:\/\/\S+/) || [])[0];
      sources++;
      const ok = url && (/archive\.org\//.test(url)
        ? !!parseArchiveUrl(url) || /[?&]query=/.test(url)
        : /(?:youtube\.com|youtu\.be)\//.test(url) && (
          /[?&]list=[A-Za-z0-9_-]+/.test(url) ||
          /[?&]v=[A-Za-z0-9_-]{11}|youtu\.be\/[A-Za-z0-9_-]{11}|\/(?:live|shorts|embed)\/[A-Za-z0-9_-]{11}/.test(url) ||
          /youtube\.com\/(?:@|channel\/|c\/|user\/)/.test(url)));
      if (!ok) unusable.push(`${file}:${i + 1} ${line.slice(0, 80)}`);
    });
    // What the server itself reads out of the file is the same number of sources
    const parsed = parseYamlFile(path.join(repoDir, file));
    assert.equal(parsed.length, lines.filter((l) => l.trim() && !l.trim().startsWith('#')).length, `${file}: a line was skipped`);
  }
  assert.deepEqual(unusable, []);
  assert.ok(sources > 500, `${sources} sources`);
});
