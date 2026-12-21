'use strict';

// A channel as HLS, for players that only take HLS (iPhone, iPad, Apple TV,
// Safari). It is the same stream a tuner gets from /stream/<id>, with its
// clock kept running across videos (tsTimeline.js), cut into pieces at
// keyframes and kept in memory, a few at a time.
//
//   GET /hls/<channel>.m3u8              starts a viewing and answers with a
//                                        playlist that points at it
//   GET /hls/s/<session>/live.m3u8       the pieces there are so far
//   GET /hls/s/<session>/<n>.ts          one piece
//
// A viewing uses a tuner like any stream, and ends when nobody has asked it
// for anything for a while.

const crypto = require('crypto');
const { Writable } = require('stream');
const { createTimeline, readTimestamp, PACKET } = require('./tsTimeline');

const SYNC = 0x47;
const TARGET_S = 4; // cut at the first keyframe after this much
const LONGEST_S = 12; // a piece this long is cut even without a keyframe
const LISTED = 6; // pieces in the playlist
const KEPT = 10; // pieces kept (a slow player may still ask for one just dropped from the list)
const IDLE_MS = 30000; // a viewing nobody asks about for this long is ended
const FIRST_WAIT_MS = 45000; // how long a playlist request waits for the first piece

// --- cutting a transport stream into pieces ---------------------------------------

const VIDEO_TYPES = new Set([0x01, 0x02, 0x1b, 0x24]); // MPEG-1/2, H.264, H.265

/**
 * Cuts an MPEG-TS stream into pieces that each start with the stream's
 * tables and, as far as the stream allows, a keyframe. `push(packets)` takes
 * whole packets; `onPiece({ data, duration })` gets each finished piece.
 */
function createSegmenter(onPiece, { target = TARGET_S, longest = LONGEST_S } = {}) {
  let pmtPid = -1;
  let videoPid = -1;
  let clockPid = -1; // the stream whose timestamps time the pieces: video, else the first one seen
  let pat = null;
  let pmt = null;
  let packets = [];
  let pieceStart = null; // the time (90 kHz) the current piece starts at
  let lastTime = null;

  function readTables(p, pid, payload) {
    const pointer = p[payload];
    const at = payload + 1 + pointer;
    if (at + 12 > PACKET) return;
    const length = ((p[at + 1] & 0x0f) << 8) | p[at + 2];
    const end = Math.min(at + 3 + length - 4, PACKET); // before the CRC
    if (pid === 0 && p[at] === 0x00) {
      pat = Buffer.from(p);
      for (let i = at + 8; i + 4 <= end; i += 4) {
        const program = (p[i] << 8) | p[i + 1];
        if (program !== 0) { pmtPid = ((p[i + 2] & 0x1f) << 8) | p[i + 3]; break; }
      }
    } else if (pid === pmtPid && p[at] === 0x02) {
      pmt = Buffer.from(p);
      const infoLength = ((p[at + 10] & 0x0f) << 8) | p[at + 11];
      let first = -1;
      let video = -1;
      for (let i = at + 12 + infoLength; i + 5 <= end;) {
        const type = p[i];
        const esPid = ((p[i + 1] & 0x1f) << 8) | p[i + 2];
        const esInfo = ((p[i + 3] & 0x0f) << 8) | p[i + 4];
        if (first === -1) first = esPid;
        if (video === -1 && VIDEO_TYPES.has(type)) video = esPid;
        i += 5 + esInfo;
      }
      videoPid = video;
      clockPid = video !== -1 ? video : first;
    }
  }

  function finish(nextStart) {
    if (!packets.length) return;
    const duration = pieceStart != null && nextStart != null ? Math.max(0.001, (nextStart - pieceStart) / 90000) : 0;
    const body = Buffer.concat(packets);
    const head = [pat, pmt].filter(Boolean);
    // Each piece opens with the tables, so it can be played on its own
    const startsWithTables = head.length && body.length >= PACKET && ((body[1] & 0x1f) << 8 | body[2]) === 0;
    onPiece({ data: startsWithTables ? body : Buffer.concat([...head, body]), duration });
    packets = [];
  }

  function packet(p) {
    if (p[0] !== SYNC) return;
    const pid = ((p[1] & 0x1f) << 8) | p[2];
    const pusi = (p[1] & 0x40) !== 0;
    const control = (p[3] >> 4) & 0x03;
    let payload = 4;
    let randomAccess = false;
    if (control & 0x02) {
      payload = 5 + p[4];
      randomAccess = p[4] > 0 && (p[5] & 0x40) !== 0;
    }
    if (pusi && (control & 0x01) && (pid === 0 || pid === pmtPid) && payload < PACKET) readTables(p, pid, payload);

    if (pusi && (control & 0x01) && pid === clockPid && payload + 14 <= PACKET &&
        p[payload] === 0 && p[payload + 1] === 0 && p[payload + 2] === 1) {
      const flags = p[payload + 7] >> 6;
      if (flags === 2 || flags === 3) {
        const time = readTimestamp(p, flags === 3 ? payload + 14 : payload + 9); // DTS when there is one
        const keyframe = pid !== videoPid || randomAccess;
        if (pieceStart == null) pieceStart = time;
        else {
          const length = (time - pieceStart) / 90000;
          if (length < 0) pieceStart = time; // can't be; start timing again
          else if ((keyframe && length >= target) || length >= longest) {
            finish(time);
            pieceStart = time;
          }
        }
        lastTime = time;
      }
    }
    packets.push(Buffer.from(p));
  }

  return {
    push(buf) {
      for (let at = 0; at + PACKET <= buf.length; at += PACKET) packet(buf.subarray(at, at + PACKET));
    },
    // The stream has ended: what is left is a piece too
    end() { finish(lastTime); },
  };
}

// --- a playlist ------------------------------------------------------------------------

function playlist(pieces, sequence, ended) {
  const longest = Math.max(1, ...pieces.map((p) => Math.ceil(p.duration)));
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${longest}`, `#EXT-X-MEDIA-SEQUENCE:${sequence}`];
  for (const piece of pieces) lines.push(`#EXTINF:${piece.duration.toFixed(3)},`, `${piece.n}.ts`);
  if (ended) lines.push('#EXT-X-ENDLIST');
  return `${lines.join('\n')}\n`;
}

// --- a viewing -------------------------------------------------------------------------

// What the stream code writes to: an Express response's methods, a stream of
// its own, nobody on the other end
class Sink extends Writable {
  constructor(onData) {
    super();
    this.onData = onData;
    this.headers = {};
    this.headersSent = false;
    this.statusCode = 200;
    this.failure = null;
  }
  setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; return this; }
  getHeader(name) { return this.headers[String(name).toLowerCase()]; }
  flushHeaders() { this.headersSent = true; }
  status(code) { this.statusCode = code; return this; }
  type() { return this; }
  json(body) {
    this.failure = (body && body.error) || `The channel answered ${this.statusCode}`;
    this.end();
    return this;
  }
  _write(chunk, encoding, callback) {
    try { this.onData(chunk); } catch (err) { return callback(err); }
    callback();
  }
}

const sessions = new Map();

function createSession(channelId, start) {
  const id = crypto.randomBytes(12).toString('hex');
  const session = {
    id,
    channelId,
    pieces: [],
    next: 0,
    ended: false,
    failure: null,
    lastAsked: Date.now(),
    waiting: new Set(),
  };
  const timeline = createTimeline();
  const segmenter = createSegmenter(({ data, duration }) => {
    session.pieces.push({ n: session.next++, data, duration });
    while (session.pieces.length > KEPT) session.pieces.shift();
    for (const wake of session.waiting) wake();
  });
  const sink = new Sink((chunk) => segmenter.push(timeline.fix(chunk)));
  session.sink = sink;
  const done = () => {
    if (session.ended) return;
    session.ended = true;
    session.failure = sink.failure;
    segmenter.end();
    for (const wake of session.waiting) wake();
    clearInterval(session.watch);
    // Kept a little so a player can still read the end, then forgotten
    setTimeout(() => sessions.delete(id), IDLE_MS).unref?.();
  };
  sink.on('finish', done);
  sink.on('close', done);
  sink.on('error', done);
  session.watch = setInterval(() => {
    if (Date.now() - session.lastAsked > IDLE_MS) stop(session);
  }, 5000);
  session.watch.unref?.();
  sessions.set(id, session);
  Promise.resolve()
    .then(() => start(sink))
    .catch((err) => {
      sink.failure = sink.failure || err.message;
      stop(session);
    });
  return session;
}

function stop(session) {
  try { session.sink.destroy(); } catch { /* already stopped */ }
}

// Waits until the viewing has a piece (or has ended, or the wait is over)
function firstPiece(session, waitMs) {
  if (session.pieces.length || session.ended) return Promise.resolve();
  return new Promise((resolve) => {
    const wake = () => { clearTimeout(timer); session.waiting.delete(wake); resolve(); };
    const timer = setTimeout(wake, waitMs);
    session.waiting.add(wake);
  });
}

function stopAll() {
  for (const session of sessions.values()) stop(session);
}

module.exports = {
  createSegmenter, playlist, createSession, firstPiece, sessions, stopAll, Sink,
  LISTED, IDLE_MS, FIRST_WAIT_MS,
};
