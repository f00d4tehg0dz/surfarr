'use strict';

// The daily maintenance job's judgement calls: is a video gone for good, and
// is a 24/7 stream live? YouTube is played by a stubbed fetch.

const test = require('node:test');
const assert = require('node:assert/strict');

process.env.LOG_LEVEL = 'silent';
process.env.YTDLP_PATH = '/nonexistent/yt-dlp'; // the yt-dlp fallback finds nothing to run
process.env.MAINTENANCE_CHECK_GAP_MS = '0';
process.env.MAINTENANCE_COOLDOWN_MS = '300';
const db = require('./fakeMongo').install();
const { checkVideo, liveStatus, isRunning, getLastRun, availabilitySweep, nextRunAt } = require('../src/jobs/maintenance');

const realFetch = global.fetch;
let routes = [];
let asked = [];
test.beforeEach(() => {
  routes = [];
  asked = [];
  global.fetch = async (url, init = {}) => {
    asked.push(String(url));
    const hit = routes.find(([re]) => re.test(String(url)));
    if (!hit) throw Object.assign(new Error('network down'), { name: 'TypeError' });
    const answer = typeof hit[1] === 'function' ? hit[1](init) : hit[1];
    if (answer instanceof Error) throw answer;
    return new Response(answer.body || '', { status: answer.status || 200 });
  };
});
test.after(() => {
  global.fetch = realFetch;
});

const page = (status, reason) => `<script>var ytInitialPlayerResponse = {"playabilityStatus":{"status":"${status}"${reason ? `,"reason":"${reason}"` : ''}},"videoDetails":{}};</script>`;

test('a video YouTube still describes is alive; one it has never heard of is dead', async () => {
  routes = [[/oembed/, { status: 200, body: '{}' }]];
  assert.equal(await checkVideo('aaaaaaaaaaa'), 'ok');
  assert.match(asked[0], /oembed\?format=json&url=https%3A%2F%2Fwww\.youtube\.com%2Fwatch%3Fv%3Daaaaaaaaaaa/);
  routes = [[/oembed/, { status: 404 }]];
  assert.equal(await checkVideo('aaaaaaaaaaa'), 'dead:unavailable (removed or does not exist)');
  routes = [[/oembed/, { status: 400 }]];
  assert.match(await checkVideo('aaaaaaaaaaa'), /^dead:/);
});

test('"not allowed to embed" is not "dead": the watch page decides', async () => {
  const withPage = (body) => { routes = [[/oembed/, { status: 401 }], [/watch\?v=/, { status: 200, body }]]; };
  withPage(page('OK'));
  assert.equal(await checkVideo('aaaaaaaaaaa'), 'ok', 'embedding switched off, but it plays');
  withPage(page('LOGIN_REQUIRED', 'This video is private'));
  assert.equal(await checkVideo('aaaaaaaaaaa'), 'dead:private video');
  withPage(page('ERROR', 'Video unavailable'));
  assert.equal(await checkVideo('aaaaaaaaaaa'), 'dead:Video unavailable');
  withPage(page('UNPLAYABLE', 'This video has been removed for violating the Terms of Service'));
  assert.match(await checkVideo('aaaaaaaaaaa'), /^dead:This video has been removed/);
  withPage(page('LOGIN_REQUIRED', 'Sign in to confirm your age'));
  assert.equal(await checkVideo('aaaaaaaaaaa'), 'unknown:LOGIN_REQUIRED', 'age-restricted is left alone');
  withPage('<html>consent wall, no player data</html>');
  assert.match(await checkVideo('aaaaaaaaaaa'), /^unknown:/, 'and with no data and no yt-dlp, nobody is declared dead');
});

test('trouble reaching YouTube never counts against the video', async () => {
  routes = [];
  assert.equal(await checkVideo('aaaaaaaaaaa'), 'unknown:network');
  routes = [[/oembed/, Object.assign(new Error('aborted'), { name: 'AbortError' })]];
  assert.equal(await checkVideo('aaaaaaaaaaa'), 'unknown:timeout');
  routes = [[/oembed/, { status: 429 }]];
  assert.equal(await checkVideo('aaaaaaaaaaa'), 'unknown:http 429');
  routes = [[/oembed/, { status: 500 }]];
  assert.equal(await checkVideo('aaaaaaaaaaa'), 'unknown:http 500');
  routes = [[/oembed/, { status: 403 }], [/watch\?v=/, Object.assign(new Error('reset'), { name: 'TypeError' })]];
  assert.equal(await checkVideo('aaaaaaaaaaa'), 'unknown:watch page');
});

test('Internet Archive videos are checked at the Archive, not at YouTube', async () => {
  const id = 'ia:some.item/Episode 01.mp4';
  routes = [[/archive\.org/, (init) => ({ status: init.headers.Range ? 206 : 200 })]];
  assert.equal(await checkVideo(id), 'ok');
  assert.ok(asked.every((u) => /archive\.org\/download\/some\.item\//.test(u)), asked.join());
  routes = [[/archive\.org/, { status: 404 }]];
  assert.equal(await checkVideo(id), 'dead:removed from the Internet Archive');
  routes = [[/archive\.org/, { status: 403 }]];
  assert.equal(await checkVideo(id), 'dead:access restricted on the Internet Archive');
  routes = [[/archive\.org/, { status: 503 }]];
  assert.equal(await checkVideo(id), 'unknown:archive http 503');
  routes = [];
  assert.equal(await checkVideo(id), 'unknown:archive network');
});

test('live status is read off the watch page', async () => {
  const watch = (extra) => `{"videoDetails":{"videoId":"lllllllllll","title":"News \\u0026 Weather 24/7","isLiveContent":true${extra}}`;
  routes = [[/youtube\.com/, { body: `${watch('')},"isLiveNow":true` }]];
  assert.deepEqual(await liveStatus('https://www.youtube.com/watch?v=lllllllllll'), { live: true, videoId: 'lllllllllll', title: 'News & Weather 24/7', via: 'page' });
  routes = [[/youtube\.com/, { body: `${watch('')},"isLiveNow":false` }]];
  assert.equal((await liveStatus('https://www.youtube.com/watch?v=lllllllllll')).live, false);
  // No verdict on the page and no yt-dlp to ask: unknown, with the reason
  routes = [[/youtube\.com/, { body: '<title>Before you continue to YouTube</title>' }]];
  assert.deepEqual(await liveStatus('https://www.youtube.com/watch?v=lllllllllll'), { live: null, why: 'consent page' });
  routes = [[/youtube\.com/, { body: 'Our systems have detected unusual traffic' }]];
  assert.equal((await liveStatus('https://www.youtube.com/watch?v=lllllllllll')).why, 'bot check');
  routes = [];
  assert.deepEqual(await liveStatus('https://www.youtube.com/watch?v=lllllllllll'), { live: null, why: 'network' });
});

test('nothing has run yet', () => {
  assert.equal(isRunning(), false);
  assert.equal(getLastRun(), null);
});

// --- the nightly sweep ---------------------------------------------------------------------

const id11 = (n) => `v${String(n).padStart(10, '0')}`;
function library(count) {
  db.Video.docs = Array.from({ length: count }, (_, i) => ({ _id: `v${i}`, id: id11(i), lastVerified: new Date(2026, 0, 1 + (i % 28)) }));
  db.PluginVideo.docs = [];
}

test('the sweep marks what is gone, stamps what is fine, and leaves the rest alone', async () => {
  library(6);
  db.PluginVideo.docs = [{ _id: 'p0', id: 'pluginvid00' }, { _id: 'p1', id: 'pluginvid01', isDead: true }, { _id: 'p2', id: 'pluginvid02', excluded: true }];
  routes = [
    [new RegExp(id11(1)), { status: 404 }],
    [new RegExp(id11(2)), { status: 429 }],
    [/pluginvid00/, { status: 404 }],
    [/oembed/, { status: 200, body: '{}' }],
  ];
  const stats = await availabilitySweep(20, 2, false);
  assert.deepEqual([stats.checked, stats.ok, stats.dead, stats.unknown, stats.stopped], [7, 4, 2, 1, null]);
  assert.deepEqual(stats.reasons, { 'unavailable (removed or does not exist)': 2, 'unknown:http 429': 1 });
  const byId = Object.fromEntries(db.Video.docs.map((d) => [d.id, d]));
  assert.equal(byId[id11(1)].isDead, true);
  assert.equal(byId[id11(1)].deadReason, 'unavailable (removed or does not exist)');
  assert.equal(byId[id11(0)].isDead, undefined);
  assert.ok(byId[id11(0)].lastVerified > new Date(2026, 6, 1), 'a video that checks out is stamped');
  assert.ok(byId[id11(2)].lastVerified < new Date(2026, 6, 1), 'one that could not be checked is asked about again next time');
  assert.equal(db.PluginVideo.docs[0].isDead, true, 'plugin channels are swept too');
  assert.equal(asked.some((u) => /pluginvid01|pluginvid02/.test(u)), false, 'dead and excluded videos are not asked about again');
});

test('a dry run changes nothing', async () => {
  library(3);
  routes = [[/oembed/, { status: 404 }]];
  const stats = await availabilitySweep(10, 1, true);
  assert.equal(stats.dead, 3);
  assert.equal(db.Video.docs.some((d) => d.isDead), false);
});

test('when YouTube starts refusing, every worker waits, then the sweep carries on', async () => {
  library(90);
  let calls = 0;
  const times = [];
  routes = [[/oembed/, () => { times.push(Date.now()); return ++calls <= 25 ? { status: 429 } : { status: 200, body: '{}' }; }]];
  const stats = await availabilitySweep(180, 3, false);
  assert.equal(stats.cooledDown, true);
  assert.equal(stats.stopped, null);
  assert.equal(stats.checked, 90, 'everything still gets checked');
  assert.ok(stats.unknown >= 25 && stats.unknown <= 27, `${stats.unknown} refused`);
  // Nobody asked YouTube anything while the pause was on
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  assert.ok(Math.max(...gaps) >= 250, `longest quiet spell was ${Math.max(...gaps)} ms`);
  assert.ok(times.filter((t) => t > times[24] + 20 && t < times[24] + 250).length <= 2, 'only requests already on their way land inside the pause');
});

test('still refused after the pause: the sweep stops and says why', async () => {
  library(200);
  routes = [[/oembed/, { status: 429 }]];
  const stats = await availabilitySweep(400, 3, false);
  assert.match(stats.stopped, /YouTube refusing requests \(unknown:http 429\).*picked up tomorrow/);
  assert.ok(stats.checked < 60, `${stats.checked} checked`);
  assert.equal(db.Video.docs.some((d) => d.isDead), false, 'and nothing is marked dead on the strength of a refusal');
});

test('a wall of "dead" answers is not believed', async () => {
  library(400);
  routes = [[/oembed/, { status: 404 }]];
  const stats = await availabilitySweep(800, 3, false);
  assert.match(stats.stopped, /dead is implausible/);
  assert.ok(stats.checked >= 200 && stats.checked < 210);
});

test('the job aims at its hour every day', () => {
  const at = (iso) => new Date(iso);
  assert.equal(nextRunAt(at('2026-12-20T01:30:00Z'), 4).toISOString(), '2026-12-20T04:00:00.000Z');
  assert.equal(nextRunAt(at('2026-12-20T04:00:00Z'), 4).toISOString(), '2026-12-21T04:00:00.000Z', 'not twice in the same minute');
  // A run that started at 04:00 and took three hours: tomorrow is still 04:00, not 07:00
  assert.equal(nextRunAt(at('2026-12-20T07:12:00Z'), 4).toISOString(), '2026-12-21T04:00:00.000Z');
  assert.equal(nextRunAt(at('2026-12-31T23:59:59Z'), 0).toISOString(), '2027-01-01T00:00:00.000Z');
});
