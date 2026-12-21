'use strict';

// Keeps an MPEG-TS stream's clock running forward across the joins between
// videos.
//
// A channel is one long stream made of one FFmpeg run after another, and every
// run starts its clock again near zero. Plex, Jellyfin and Emby put it through
// their own FFmpeg, which copes. A player reading the stream itself (ExoPlayer
// on Android, the HLS segmenter for iPhone) sees time jump backwards and
// stalls. This rewrites the stream as it goes by so that it doesn't:
//
//   - every PTS, DTS and PCR is shifted so a new run carries on just after
//     where the last one ended, instead of going back to zero
//   - the continuity counters are numbered again, so the join doesn't look
//     like lost packets (a player drops a packet whose counter repeats)
//
// Within one run nothing changes but the numbers. Only asked for by players
// that need it (/stream/<id>?timeline=continuous), and by the HLS output.

const PACKET = 188;
const SYNC = 0x47;
const WRAP = 2 ** 33; // timestamps are 33 bits of 90 kHz ticks
const HALF = 2 ** 32;
const GAP = 3600; // 40 ms between the end of one run and the start of the next
const BACK = 90000; // a step back of more than 1 s is a new run
const AHEAD = 90000 * 10; // and so is a step forward of more than 10 s

// The value nearest `near` that is `raw` plus a whole number of wraps
function nearest(raw, near) {
  return raw + Math.round((near - raw) / WRAP) * WRAP;
}

function readTimestamp(p, at) {
  return (((p[at] >> 1) & 0x07) * 2 ** 30) + (p[at + 1] * 2 ** 22) + ((p[at + 2] >> 1) * 2 ** 15) + (p[at + 3] * 2 ** 7) + (p[at + 4] >> 1);
}

function writeTimestamp(p, at, value) {
  const v = ((value % WRAP) + WRAP) % WRAP;
  const top = Math.floor(v / 2 ** 30);
  const mid = Math.floor(v / 2 ** 15) % 2 ** 15;
  const low = v % 2 ** 15;
  p[at] = (p[at] & 0xf0) | (top << 1) | 1;
  p[at + 1] = mid >> 7;
  p[at + 2] = ((mid & 0x7f) << 1) | 1;
  p[at + 3] = low >> 7;
  p[at + 4] = ((low & 0x7f) << 1) | 1;
}

function readPcr(p, at) {
  return (p[at] * 2 ** 25) + (p[at + 1] * 2 ** 17) + (p[at + 2] * 2 ** 9) + (p[at + 3] * 2) + (p[at + 4] >> 7);
}

function writePcr(p, at, value) {
  const v = ((value % WRAP) + WRAP) % WRAP;
  p[at] = Math.floor(v / 2 ** 25) & 0xff;
  p[at + 1] = Math.floor(v / 2 ** 17) & 0xff;
  p[at + 2] = Math.floor(v / 2 ** 9) & 0xff;
  p[at + 3] = Math.floor(v / 2) & 0xff;
  p[at + 4] = ((v % 2) << 7) | (p[at + 4] & 0x7f); // the extension's top bit and the reserved bits stay
}

// PES streams that carry no optional header (and so no timestamps)
const NO_HEADER = new Set([0xbc, 0xbe, 0xbf, 0xf0, 0xf1, 0xff, 0xf2, 0xf8]);

/**
 * A rewriter for one viewer's stream. `fix(chunk)` returns the bytes to send:
 * whole packets only, rewritten. A packet cut across two chunks is held back
 * until the rest of it arrives; `flush()` returns whatever is left.
 */
function createTimeline() {
  let offset = 0;
  let started = false;
  let maxOut = -Infinity; // the latest time anything has been shown at
  let latest = 0; // the last time placed, of any kind
  const last = new Map(); // key → last output time, to tell a join from normal running
  const counters = new Map(); // pid → last continuity counter sent
  let held = Buffer.alloc(0);
  let joins = 0;

  // The output time for a timestamp, moving `offset` when it is a new run.
  // `key` keeps each stream's (and the PCR's) own history.
  function place(key, raw) {
    if (!started) {
      started = true;
      offset = 0;
      last.set(key, raw);
      latest = raw;
      return raw;
    }
    // A stream not seen since the last join is placed near the others
    const before = last.has(key) ? last.get(key) : Number.isFinite(maxOut) ? maxOut : latest;
    let out = nearest(raw + offset, before);
    if (out < before - BACK || out > before + AHEAD) {
      const end = Number.isFinite(maxOut) ? maxOut : latest;
      offset = end + GAP - raw;
      out = end + GAP;
      joins++;
      // Every stream starts afresh from the join
      last.clear();
    }
    last.set(key, out);
    latest = out;
    return out;
  }

  function seen(out) {
    if (out > maxOut) maxOut = out;
  }

  function packet(p) {
    if (p[0] !== SYNC) return;
    const pid = ((p[1] & 0x1f) << 8) | p[2];
    if (pid === 0x1fff) return; // padding
    const pusi = (p[1] & 0x40) !== 0;
    const control = (p[3] >> 4) & 0x03;
    const hasPayload = (control & 0x01) !== 0;

    // Continuity: numbered again so a join reads as an unbroken stream
    if (hasPayload) {
      const next = counters.has(pid) ? (counters.get(pid) + 1) & 0x0f : p[3] & 0x0f;
      counters.set(pid, next);
      p[3] = (p[3] & 0xf0) | next;
    } else if (counters.has(pid)) {
      p[3] = (p[3] & 0xf0) | counters.get(pid);
    }

    let payload = 4;
    if (control & 0x02) {
      const length = p[4];
      payload = 5 + length;
      if (length >= 7 && (p[5] & 0x10)) {
        const out = place('pcr', readPcr(p, 6));
        writePcr(p, 6, out);
      }
    }
    if (!pusi || !hasPayload || payload + 19 > PACKET) return;
    if (p[payload] !== 0 || p[payload + 1] !== 0 || p[payload + 2] !== 1) return; // not a PES (a table)
    if (NO_HEADER.has(p[payload + 3])) return;
    const flags = p[payload + 7] >> 6;
    if (flags !== 2 && flags !== 3) return;
    const ptsAt = payload + 9;
    const dtsAt = payload + 14;
    const pts = readTimestamp(p, ptsAt);
    if (flags === 3) {
      const dts = readTimestamp(p, dtsAt);
      const outDts = place(`es${pid}`, dts);
      const outPts = outDts + (nearest(pts, dts) - dts);
      writeTimestamp(p, dtsAt, outDts);
      writeTimestamp(p, ptsAt, outPts);
      seen(outPts);
    } else {
      const outPts = place(`es${pid}`, pts);
      writeTimestamp(p, ptsAt, outPts);
      seen(outPts);
    }
  }

  function fix(chunk) {
    let data = held.length ? Buffer.concat([held, chunk]) : Buffer.from(chunk);
    // Find the packet boundary again if the stream slipped
    let start = 0;
    while (start < data.length && data[start] !== SYNC) start++;
    if (start) data = data.subarray(start);
    const whole = data.length - (data.length % PACKET);
    held = Buffer.from(data.subarray(whole));
    const out = data.subarray(0, whole);
    for (let at = 0; at < whole; at += PACKET) packet(out.subarray(at, at + PACKET));
    return out;
  }

  function flush() {
    const rest = held;
    held = Buffer.alloc(0);
    return rest;
  }

  return { fix, flush, get joins() { return joins; } };
}

/**
 * Rewrites everything an Express response sends from here on, while it is
 * sending MPEG-TS. Errors sent as JSON go out untouched.
 */
function applyToResponse(res) {
  const timeline = createTimeline();
  const write = res.write.bind(res);
  const end = res.end.bind(res);
  const isTs = () => /video\/mp2t/i.test(String(res.getHeader('Content-Type') || ''));
  res.write = (chunk, encoding, callback) => {
    if (!isTs() || chunk == null || typeof chunk === 'string') return write(chunk, encoding, callback);
    const fixed = timeline.fix(chunk);
    if (typeof encoding === 'function') { callback = encoding; encoding = undefined; }
    if (!fixed.length) {
      if (callback) process.nextTick(callback);
      return true;
    }
    return write(fixed, callback);
  };
  res.end = (...args) => {
    if (isTs()) {
      const rest = timeline.flush();
      if (rest.length && !res.writableEnded) {
        try { write(rest); } catch { /* the viewer has gone */ }
      }
    }
    return end(...args);
  };
  return timeline;
}

module.exports = { createTimeline, applyToResponse, readTimestamp, writeTimestamp, readPcr, writePcr, PACKET };
