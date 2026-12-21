// The IPTV settings screens' logic: turning the form into a source config and
// back, the channel list's edits, and stream profile forms.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../src/components/settings/iptvForm.js';

test('form → config: only what was filled in', () => {
  assert.deepEqual(F.formToConfig({ ...F.EMPTY_FORM, iptv: ' https://p.example/list.m3u ' }, 2000), { iptv: 'https://p.example/list.m3u', channelNumberStart: '2000' });
  assert.deepEqual(
    F.formToConfig({ ...F.EMPTY_FORM, name: ' My TV ', iptv: 'x.m3u', epg: 'https://a.example/g.xml\n\n https://b.example/us.xml.gz ', group: ' News ', profile: 'transcode' }, 1000),
    { name: 'My TV', iptv: 'x.m3u', epg: ['https://a.example/g.xml', 'https://b.example/us.xml.gz'], channelNumberStart: '1000', group: 'News', profile: 'transcode' },
  );
  assert.equal(F.formToConfig({ ...F.EMPTY_FORM, iptv: 'x', epg: 'one.xml\r\n' }).epg, 'one.xml', 'one guide is written as one, not a list');
  assert.equal('profile' in F.formToConfig({ ...F.EMPTY_FORM, iptv: 'x', profile: 'ffmpeg' }), false, 'the default profile is not written down');
});

test('config → form → config comes back the same', () => {
  for (const cfg of [
    { name: 'A', iptv: 'https://p.example/a.m3u', epg: ['https://g.example/1.xml', 'two.xml.gz'], channelNumberStart: 3000, group: 'G', profile: 'proxy' },
    { iptv: 'a.m3u', epg: 'guide.xml' },
    { name: 'Offset', iptv: 'a.m3u', numberOffset: 500 },
    { name: 'Own numbers', iptv: 'a.m3u', keepNumbers: true },
  ]) {
    const back = F.formToConfig(F.configToForm(cfg));
    for (const [k, v] of Object.entries(cfg)) assert.deepEqual(String(back[k]), String(v), `${k} of ${JSON.stringify(cfg)}`);
  }
  assert.equal(F.configToForm({ iptv: 'x', epg: ['a', 'b'] }).epg, 'a\nb');
});

const preview = (total, truncated = false) => ({ config: { name: 'From the playlist' }, truncated, total });

test('saving: every channel ticked means "follow the playlist"; a few ticked are listed', () => {
  const form = { ...F.EMPTY_FORM, iptv: 'x.m3u' };
  const all = F.buildSaveConfig({ mode: 'form', form, preview: preview(2), selected: new Set(['id:a', 'id:b']), editing: null, nextStart: 1000 });
  assert.equal('include' in all, false);
  assert.equal(all.name, 'From the playlist', 'the name the server worked out, when the box was left empty');
  const some = F.buildSaveConfig({ mode: 'form', form, preview: preview(2), selected: new Set(['id:a']), editing: null, nextStart: 1000 });
  assert.deepEqual(some.include, ['id:a']);
  // A list too long to show whole can't be "all of it" by counting ticks
  const cut = F.buildSaveConfig({ mode: 'form', form, preview: preview(2, true), selected: new Set(['id:a', 'id:b']), editing: null });
  assert.deepEqual(cut.include, ['id:a', 'id:b']);
});

test('saving an edit keeps what the form has no fields for', () => {
  const editing = { enabled: false, config: { name: 'N', iptv: 'x', epgMap: { 'name:a': 'A.us' }, profiles: { 'name:b': 'proxy' }, include: ['old'] } };
  const saved = F.buildSaveConfig({ mode: 'form', form: { ...F.EMPTY_FORM, name: 'N', iptv: 'x' }, preview: preview(1), selected: new Set(['name:a']), editing });
  assert.deepEqual(saved.epgMap, { 'name:a': 'A.us' }, 'guide channels picked by hand');
  assert.deepEqual(saved.profiles, { 'name:b': 'proxy' }, 'per-channel profiles');
  assert.equal(saved.enabled, false, 'editing a switched-off source does not switch it on');
  assert.equal('include' in saved, false);
  // In JSON mode the JSON is the whole truth
  const json = F.buildSaveConfig({ mode: 'json', form: F.EMPTY_FORM, preview: { config: { name: 'J', iptv: 'x', include: ['stale'] }, truncated: false, total: 2 }, selected: new Set(['name:a']), editing });
  assert.deepEqual(json, { name: 'J', iptv: 'x', include: ['name:a'] });
});

test('which channels start ticked, and searching the list', () => {
  const channels = [
    { key: 'id:one.tv', name: 'One', tvgId: 'one.tv', group: 'News' },
    { key: 'name:two', name: 'Two', tvgId: '', group: 'Sport' },
    { key: 'name:three', name: 'Three', tvgId: '', group: 'News' },
  ];
  assert.equal(F.chosenKeys(channels, undefined), null, 'no "include": all of them');
  assert.equal(F.chosenKeys(channels, []), null);
  assert.deepEqual([...F.chosenKeys(channels, ['ONE.TV', ' two ', 'name:three', 'gone'])].sort(), ['id:one.tv', 'name:three', 'name:two'], 'by tvg-id, by name or by key, any letter case');
  assert.deepEqual(F.filterChannels(channels, '', null).length, 3);
  assert.deepEqual(F.filterChannels(channels, 'THR', 'News').map((c) => c.name), ['Three']);
  assert.deepEqual(F.filterChannels(channels, 'one.tv', null).map((c) => c.name), ['One']);
  assert.deepEqual(F.filterChannels(channels, 'x', null), []);
});

test('what to search the guide for: the name without the tags playlists add', () => {
  const cases = { 'USA  FOX NEWS HD': 'FOX NEWS', 'US: CNN FHD': 'CNN', 'US - ESPN 2': 'ESPN 2', 'UK | BBC One': 'BBC One', '[UK] BBC One': 'BBC One', '(US) - TNT 4K': 'TNT', 'US|HBO': 'HBO',
    'USA Network': 'USA Network', 'Discovery': 'Discovery', 'Sky Cinema 1080p HEVC': 'Sky Cinema', '': '' };
  for (const [name, hint] of Object.entries(cases)) assert.equal(F.searchHint(name), hint, name);
  assert.equal(F.searchHint(null), '');
});

test('edits made in a channel list fold into the source config', () => {
  const config = { name: 'N', iptv: 'x', epgMap: { 'name:a': 'A.us', 'name:c': 'C.us' }, profiles: { 'name:b': 'proxy' } };
  const edited = F.applyChannelEdits(config, { guide: { 'name:a': null, 'name:d': '', 'name:e': 'E.us' }, profile: { 'name:b': '', 'name:f': 'transcode' } });
  assert.deepEqual(edited, { name: 'N', iptv: 'x', epgMap: { 'name:c': 'C.us', 'name:d': '', 'name:e': 'E.us' }, profiles: { 'name:f': 'transcode' } }, 'null = automatic again, "" = no guide');
  assert.deepEqual(config.epgMap, { 'name:a': 'A.us', 'name:c': 'C.us' }, 'the config that was passed in is not touched');
  assert.deepEqual(F.applyChannelEdits({ iptv: 'x', epgMap: { 'name:a': 'A' }, profiles: { 'name:a': 'proxy' } }, { guide: { 'name:a': null }, profile: { 'name:a': '' } }), { iptv: 'x' }, 'an emptied map leaves no key behind');
  assert.deepEqual(F.applyChannelEdits({ iptv: 'x' }, {}), { iptv: 'x' });
});

test('filtering a source\'s channels', () => {
  const channels = [{ name: 'Alpha', channelNumber: 1000, guide: { name: 'Fox News' } }, { name: 'Beta', channelNumber: 1001, guide: null }];
  assert.deepEqual(F.filterSourceChannels(channels, '', 'missing').map((c) => c.name), ['Beta']);
  assert.deepEqual(F.filterSourceChannels(channels, 'fox', 'all').map((c) => c.name), ['Alpha'], 'by the guide channel it found');
  assert.deepEqual(F.filterSourceChannels(channels, '1001', 'all').map((c) => c.name), ['Beta'], 'by number');
  assert.deepEqual(F.filterSourceChannels(channels, 'ALPHA', 'missing'), []);
});

test('profile form ↔ profile', () => {
  const profile = F.formToProfile({ ...F.EMPTY_PROFILE, name: ' Antenna ', mode: 'transcode', userAgent: ' VLC/3 ', headers: 'Origin: https://o.example\n\n X-Token : a:b ', deinterlace: true, reconnect: false, videoBitrate: '4000', timeoutSeconds: 30 });
  assert.deepEqual(profile, { name: 'Antenna', mode: 'transcode', userAgent: 'VLC/3', headers: { Origin: 'https://o.example', 'X-Token': 'a:b' }, videoBitrate: '4000', deinterlace: true, reconnect: false, timeoutSeconds: '30' });
  assert.deepEqual(F.formToProfile({ ...F.EMPTY_PROFILE, name: 'Plain' }), { name: 'Plain', mode: 'ffmpeg' }, 'nothing but the defaults');
  assert.throws(() => F.formToProfile({ ...F.EMPTY_PROFILE, name: 'x', headers: 'no colon here' }), /Name: value/);
  assert.throws(() => F.formToProfile({ ...F.EMPTY_PROFILE, name: 'x', headers: ': no name' }), /Name: value/);

  const form = F.profileToForm({ name: 'A', mode: 'proxy', headers: { Origin: 'o', Cookie: 'k=v' }, reconnect: false, timeoutSeconds: 30, analyze: 'fast' });
  assert.equal(form.headers, 'Origin: o\nCookie: k=v');
  assert.equal(form.reconnect, false);
  assert.equal(F.profileToForm({ name: 'B' }).reconnect, true, 'reconnecting is on unless switched off');
  assert.deepEqual(F.formToProfile(form), { name: 'A', mode: 'proxy', headers: { Origin: 'o', Cookie: 'k=v' }, reconnect: false, timeoutSeconds: '30', analyze: 'fast' });
  assert.deepEqual(F.textToHeaders(''), {});
  assert.equal(F.headersToText(undefined), '');
});

test('how a guide match is described', () => {
  assert.equal(F.howText('manual'), 'picked by you');
  assert.equal(F.howText('id'), 'matched by tvg-id');
  assert.equal(F.howText('similar'), 'matched by a similar name');
  assert.equal(F.howText('whatever'), '');
});

test('words to take out of channel names: the form, and back', () => {
  assert.deepEqual(F.formToConfig({ ...F.EMPTY_FORM, iptv: 'x', removeFromNames: ' USA, HD ,, USA ' }).removeFromNames, ['USA', 'HD']);
  assert.equal('removeFromNames' in F.formToConfig({ ...F.EMPTY_FORM, iptv: 'x', removeFromNames: ' , ' }), false);
  assert.equal(F.configToForm({ iptv: 'x', removeFromNames: ['USA', 'HD'] }).removeFromNames, 'USA, HD');
  assert.equal(F.configToForm({ iptv: 'x' }).removeFromNames, '');
});

test('names set by hand: kept through an edit of the source, changed in the channel list', () => {
  const editing = { enabled: true, config: { iptv: 'x', names: { 'name:a': 'A' }, epgMap: { 'name:a': 'A.us' } } };
  const saved = F.buildSaveConfig({ mode: 'form', form: { ...F.EMPTY_FORM, iptv: 'x' }, preview: { config: { name: 'P' }, truncated: false, total: 1 }, selected: new Set(['name:a']), editing });
  assert.deepEqual(saved.names, { 'name:a': 'A' });

  const config = { iptv: 'x', names: { 'name:a': 'A', 'name:b': 'B' } };
  assert.deepEqual(F.applyChannelEdits(config, { name: { 'name:a': '', 'name:c': '  Cee  ', 'name:d': 'D'.repeat(90) } }).names, { 'name:b': 'B', 'name:c': 'Cee', 'name:d': 'D'.repeat(80) });
  assert.equal('names' in F.applyChannelEdits({ iptv: 'x', names: { 'name:a': 'A' } }, { name: { 'name:a': '' } }), false, 'emptied: no key left');
});

test('the channel list is searched by the playlist name too', () => {
  const channels = [{ key: 'name:usa-fxx', name: 'FXX', sourceName: 'USA- FXX', channelNumber: 1001 }];
  assert.equal(F.filterSourceChannels(channels, 'usa-', 'all').length, 1);
  assert.equal(F.filterSourceChannels(channels, 'fxx', 'all').length, 1);
});
