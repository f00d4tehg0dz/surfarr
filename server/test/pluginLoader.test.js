'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tmpDir, quiet } = require('./helpers');

const dir = tmpDir();
process.env.PLUGINS_DIR = dir;

const { loadPlugins, parseYamlFile } = require('../src/plugins/pluginLoader');

const write = (name, body) => fs.writeFileSync(path.join(dir, name), typeof body === 'string' ? body : JSON.stringify(body, null, 2));

function load() {
  const q = quiet();
  try {
    return { plugins: loadPlugins(), lines: q.lines };
  } finally {
    q.restore();
  }
}

test.beforeEach(() => {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true });
});

test('parseYamlFile: one source per line, comments skipped, year stripped', () => {
  write(
    'shows.yaml',
    [
      '# a comment with https://www.youtube.com/playlist?list=IGNORED',
      '1991 - Doug - https://www.youtube.com/playlist?list=PLdoug',
      '',
      'Rugrats - https://www.youtube.com/playlist?list=PLrugrats   ',
      '1980s - Public Access - https://archive.org/details/public-access',
      'not a source line',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    ].join('\r\n')
  );
  assert.deepEqual(parseYamlFile(path.join(dir, 'shows.yaml')), [
    { showName: 'Doug', url: 'https://www.youtube.com/playlist?list=PLdoug' },
    { showName: 'Rugrats', url: 'https://www.youtube.com/playlist?list=PLrugrats' },
    { showName: 'Public Access', url: 'https://archive.org/details/public-access' },
    { showName: 'Untitled', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  ]);
  assert.deepEqual(parseYamlFile(path.join(dir, 'missing.yaml')), []);
});

test('parseYamlFile: a YouTube "show" page is read as its playlist, and http:// counts', () => {
  write(
    'shows.yaml',
    [
      'Power Rangers Zeo - https://www.youtube.com/show/VLPLzeo_123-abc?sbp=KgtNaVJIRXVReVAxMEAB',
      '1979 - An Old Link - http://www.youtube.com/watch?v=iXrZrUmmsp8',
      'A show page with no playlist in it - https://www.youtube.com/show/SCabc',
    ].join('\n')
  );
  assert.deepEqual(parseYamlFile(path.join(dir, 'shows.yaml')), [
    { showName: 'Power Rangers Zeo', url: 'https://www.youtube.com/playlist?list=PLzeo_123-abc' },
    { showName: 'An Old Link', url: 'http://www.youtube.com/watch?v=iXrZrUmmsp8' },
    { showName: 'A show page with no playlist in it', url: 'https://www.youtube.com/show/SCabc' },
  ]);
});

test('a plugin becomes a channel', () => {
  write('doug.yaml', '1991 - Doug - https://www.youtube.com/playlist?list=PLdoug\n');
  write('doug.json', { name: 'Doug TV', channelNumber: 120, yamlFile: 'doug.yaml', category: 'Cartoons' });
  const { plugins } = load();
  assert.equal(plugins.length, 1);
  const ch = plugins[0];
  assert.equal(ch.id, 'ch-plugin-doug-tv');
  assert.equal(ch.isPlugin, true);
  assert.equal(ch.channelNumber, 120);
  assert.equal(ch.pluginConfig.category, 'Cartoons');
  assert.deepEqual(ch.pluginConfig.videoSources, [{ showName: 'Doug', url: 'https://www.youtube.com/playlist?list=PLdoug' }]);
  assert.equal(ch.pluginConfig.breakSources, undefined, 'no break lists, no break settings');
  assert.equal(ch.settings.includeCommercials, false);
});

test('bad plugins are skipped with a reason, good ones still load', () => {
  write('ok.yaml', 'Show - https://www.youtube.com/playlist?list=PLok\n');
  write('a-first.json', { name: 'OK', channelNumber: 130, yamlFile: 'ok.yaml' });
  write('low.json', { name: 'Low', channelNumber: 12, yamlFile: 'ok.yaml' });
  write('noname.json', { channelNumber: 131, yamlFile: 'ok.yaml' });
  write('z-dupe.json', { name: 'Dupe', channelNumber: 130, yamlFile: 'ok.yaml' });
  write('broken.json', '{ "name": ');
  const { plugins, lines } = load();
  assert.deepEqual(plugins.map((p) => p.name), ['OK'], 'of two plugins on one number the first file by name wins');
  assert.ok(lines.length >= 4, 'every skipped file is explained in the log');
});

test('issue #13: commercials and bumpers lists on a plugin', () => {
  write('mtv.yaml', '1995 - MTV - https://www.youtube.com/playlist?list=PLmtv\n');
  write('commercials.yaml', '2000 - Toys commercials - https://www.youtube.com/playlist?list=PLtoys\n');
  write('another.yml', '1999 - Soda ads - https://archive.org/details/soda-ads\n');
  write('mtv-ident.yaml', '2000 - MTV Ident - https://www.youtube.com/playlist?list=PLident\n');
  write('mtv.json', {
    name: 'MTV Italia',
    channelNumber: 611,
    yamlFile: 'mtv.yaml',
    commercials: ['commercials.yaml', 'another.yml'],
    bumpers: ['mtv-ident.yaml'],
    enabled: true,
    category: 'Music Videos',
    settings: { shuffle: true },
  });
  const ch = load().plugins[0];
  assert.deepEqual(ch.pluginConfig.breakSources, {
    commercials: [
      { showName: 'Toys commercials', url: 'https://www.youtube.com/playlist?list=PLtoys' },
      { showName: 'Soda ads', url: 'https://archive.org/details/soda-ads' },
    ],
    bumpers: [{ showName: 'MTV Ident', url: 'https://www.youtube.com/playlist?list=PLident' }],
  });
  assert.equal(ch.pluginConfig.breaksEnabled, true, 'naming lists switches breaks on');
  assert.equal(ch.settings.includeCommercials, true);
  assert.equal(ch.pluginConfig.videoSources.length, 1, 'break lists are not programmes');
  assert.equal(ch.pluginConfig.category, 'Music Videos');
});

test('issue #13: "includeCommercials": false keeps the lists but switches breaks off', () => {
  write('a.yaml', 'A - https://www.youtube.com/playlist?list=PLa\n');
  write('ads.yaml', 'Ads - https://www.youtube.com/playlist?list=PLads\n');
  write('a.json', { name: 'A', channelNumber: 140, yamlFile: 'a.yaml', commercials: 'ads.yaml', settings: { includeCommercials: false } });
  const ch = load().plugins[0];
  assert.equal(ch.pluginConfig.breaksEnabled, false);
  assert.equal(ch.settings.includeCommercials, false);
  assert.equal(ch.pluginConfig.breakSources.commercials.length, 1);
});

test('issue #13: the "breaks" block form and a missing list file', () => {
  write('a.yaml', 'A - https://www.youtube.com/playlist?list=PLa\n');
  write('idents.yaml', 'Idents - https://www.youtube.com/playlist?list=PLidents\n');
  write('a.json', {
    name: 'A',
    channelNumber: 141,
    yamlFile: 'a.yaml',
    breaks: [
      { type: 'bumpers', yamlFiles: ['idents.yaml'], enabled: true, settings: { shuffle: true } },
      { type: 'commercials', yamlFiles: ['not-there.yaml'] },
    ],
  });
  const { plugins, lines } = load();
  assert.deepEqual(plugins[0].pluginConfig.breakSources.bumpers.map((s) => s.showName), ['Idents']);
  assert.deepEqual(plugins[0].pluginConfig.breakSources.commercials, []);
  assert.ok(lines.some((l) => l.includes('not-there.yaml')), 'a list that is not there is reported');
});

test('issue #14: an IPTV source in the plugins folder is not a plugin channel', () => {
  write('ok.yaml', 'Show - https://www.youtube.com/playlist?list=PLok\n');
  write('ok.json', { name: 'OK', channelNumber: 130, yamlFile: 'ok.yaml' });
  write('italy.json', { name: 'Italian TV', iptv: 'https://example.com/it.m3u', channelNumberStart: 1000 });
  const { plugins, lines } = load();
  assert.deepEqual(plugins.map((p) => p.name), ['OK']);
  assert.equal(lines.filter((l) => /^(warn|error)/.test(l) && l.includes('Italian')).length, 0, 'and nobody complains about it');
});
