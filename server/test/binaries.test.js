'use strict';

// Finding yt-dlp and FFmpeg on whatever machine this runs on, and saying
// clearly why a configured path was not used.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const binaries = require('../src/binaries');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'surfarr-bin-'));
const ENV = ['YTDLP_PATH', 'YT_DLP_PATH', 'FFMPEG_PATH', 'FFPROBE_PATH', 'PATH'];
const before = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
function restore() {
  for (const k of ENV) {
    if (before[k] === undefined) delete process.env[k];
    else process.env[k] = before[k];
  }
}
test.afterEach(restore);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// A stand-in program: a file the system will run
function program(name) {
  const file = path.join(dir, binaries.IS_WIN ? `${name}.cmd` : name);
  fs.writeFileSync(file, binaries.IS_WIN ? '@echo fake version 1.2.3\r\n' : '#!/bin/sh\necho "fake version 1.2.3"\n');
  if (!binaries.IS_WIN) fs.chmodSync(file, 0o755);
  return file;
}

test('a Windows path is recognised as one', () => {
  for (const p of ['C:\\tools\\yt-dlp.exe', 'd:/bin/ffmpeg.exe', '\\\\nas\\share\\ffmpeg.exe']) assert.equal(binaries.isWindowsStylePath(p), true, p);
  for (const p of ['/usr/bin/ffmpeg', 'ffmpeg', './bin/yt-dlp', 'C:', '']) assert.equal(binaries.isWindowsStylePath(p), false, p);
});

test('findOnPath finds a program in PATH and nothing else', () => {
  program('surfarr-fake-tool');
  process.env.PATH = [dir, before.PATH].join(path.delimiter);
  assert.equal(path.dirname(binaries.findOnPath('surfarr-fake-tool')), dir);
  assert.equal(binaries.findOnPath('surfarr-no-such-tool'), null);
  // A folder with the right name is not a program
  fs.mkdirSync(path.join(dir, 'surfarr-a-folder'));
  assert.equal(binaries.findOnPath('surfarr-a-folder'), null);
  process.env.PATH = '';
  assert.equal(binaries.findOnPath('surfarr-fake-tool'), null);
});

test('YTDLP_PATH: a real file is used, quotes and all', () => {
  const file = program('my-yt-dlp');
  process.env.YTDLP_PATH = `"${file}"`;
  const found = binaries.resolveYtDlp();
  assert.deepEqual([found.command, found.source, found.prefixArgs, found.warnings], [file, 'env', [], []]);
  // The other spelling of the setting works too
  delete process.env.YTDLP_PATH;
  process.env.YT_DLP_PATH = file;
  assert.equal(binaries.resolveYtDlp().source, 'env');
});

test('a configured path that is wrong is said to be wrong, and the search goes on', () => {
  process.env.YTDLP_PATH = path.join(dir, 'not-here');
  const missing = binaries.resolveYtDlp();
  assert.match(missing.warnings[0], /does not exist on this machine/);
  assert.notEqual(missing.source, 'env');
  assert.ok(missing.command, 'there is always something to try to run');

  process.env.FFMPEG_PATH = 'surfarr-no-such-ffmpeg';
  assert.match(binaries.resolveFfmpeg().warnings[0], /was not found on PATH/);

  if (!binaries.IS_WIN) {
    // The classic: a .env written on Windows, copied into Docker
    process.env.FFMPEG_PATH = 'C:\\ffmpeg\\bin\\ffmpeg.exe';
    const r = binaries.resolveFfmpeg();
    assert.match(r.warnings[0], /is a Windows path but this is/);
    assert.notEqual(r.source, 'env');
  }
});

test('FFmpeg: ffprobe is taken from next to it, or from its own setting', () => {
  const ffmpeg = program('ffmpeg');
  const ffprobe = program('ffprobe');
  process.env.FFMPEG_PATH = ffmpeg;
  delete process.env.FFPROBE_PATH;
  const found = binaries.resolveFfmpeg();
  assert.deepEqual([found.command, found.source], [ffmpeg, 'env']);
  if (!binaries.IS_WIN) assert.equal(found.ffprobe, ffprobe);
  const other = program('my-ffprobe');
  process.env.FFPROBE_PATH = other;
  assert.equal(binaries.resolveFfmpeg().ffprobe, other);
});

test('probeVersion reads a version, and reports a program that will not run', () => {
  const ok = binaries.probeVersion(process.execPath, [], '--version');
  assert.equal(ok.ok, true);
  assert.match(ok.version, /^v?\d+\./);
  const fake = binaries.probeVersion(program('versioned'), []);
  assert.deepEqual([fake.ok, fake.version], [true, '1.2.3']);
  const gone = binaries.probeVersion(path.join(dir, 'not-here'), []);
  assert.equal(gone.ok, false);
  assert.ok(gone.error);
});
