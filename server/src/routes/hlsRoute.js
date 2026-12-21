'use strict';

// GET /hls/<channel>.m3u8            a channel as HLS (see streaming/hls.js)
// GET /hls/s/<session>/live.m3u8     the pieces so far
// GET /hls/s/<session>/<n>.ts        one piece
// DELETE /hls/s/<session>            the player is done: let go of the tuner now

const express = require('express');
const router = express.Router();
const hls = require('../streaming/hls');
const streamManager = require('../streaming/streamManager');
const { getDb } = require('../db/lowdb');
const config = require('../config');

const SESSION_RE = /^[0-9a-f]{24}$/;

function noStore(res) {
  res.setHeader('Cache-Control', 'no-cache, no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
}

router.get('/:file', async (req, res) => {
  const m = /^(.{1,200})\.m3u8$/.exec(req.params.file);
  if (!m) return res.status(404).json({ error: 'Not found' });
  const channelId = m[1];
  const db = getDb();
  const channel = db.data.channels.find((c) => c.id === channelId);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });
  if (!channel.enabled) return res.status(403).json({ error: 'Channel is disabled' });

  const maxTuners = db.data.settings.tunerCount || config.tunerCount;
  if (streamManager.getActiveStreamCount() >= maxTuners) {
    return res.status(503).json({ error: `All ${maxTuners} tuners are in use. Try again later.` });
  }

  const session = hls.createSession(channelId, (sink) => streamManager.startChannelStream(channelId, sink, { format: 'ts' }));
  // If the player gives up while it waits, the viewing goes too
  let gone = false;
  res.on('close', () => { if (!res.writableEnded) { gone = true; } });
  await hls.firstPiece(session, hls.FIRST_WAIT_MS);
  if (gone) {
    if (!session.pieces.length) session.sink.destroy();
    return;
  }
  if (!session.pieces.length) {
    session.sink.destroy();
    return res.status(503).json({ error: session.failure || 'The channel did not start in time. Try again.' });
  }
  noStore(res);
  res.type('application/vnd.apple.mpegurl');
  res.send(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000\ns/${session.id}/live.m3u8\n`);
});

function find(req, res) {
  const id = req.params.session;
  const session = SESSION_RE.test(id) ? hls.sessions.get(id) : null;
  if (!session) {
    res.status(404).json({ error: 'This viewing has ended. Tune the channel again.' });
    return null;
  }
  session.lastAsked = Date.now();
  return session;
}

router.delete('/s/:session', (req, res) => {
  const id = req.params.session;
  const session = SESSION_RE.test(id) ? hls.sessions.get(id) : null;
  if (session) session.sink.destroy();
  res.status(204).end();
});

router.get('/s/:session/live.m3u8', (req, res) => {
  const session = find(req, res);
  if (!session) return;
  noStore(res);
  res.type('application/vnd.apple.mpegurl');
  const listed = session.pieces.slice(-hls.LISTED);
  const sequence = listed.length ? listed[0].n : session.next;
  res.send(hls.playlist(listed, sequence, session.ended));
});

router.get('/s/:session/:piece', (req, res) => {
  const session = find(req, res);
  if (!session) return;
  const m = /^(\d{1,9})\.ts$/.exec(req.params.piece);
  const piece = m && session.pieces.find((p) => p.n === Number(m[1]));
  if (!piece) return res.status(404).json({ error: 'That piece is gone' });
  noStore(res);
  res.type('video/MP2T');
  res.send(piece.data);
});

module.exports = router;
