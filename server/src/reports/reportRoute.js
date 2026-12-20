'use strict';

// POST /api/reports — submit a broken video report
// GET  /api/reports — list all reports (admin view)
// DELETE /api/reports/:videoId — dismiss/clear a report

const express = require('express');
const router = express.Router();
const { getDb } = require('../db/lowdb');
const { validateVideo } = require('./validator');
const { parseArchiveId } = require('../content/mediaSource');

const MAX_REPORTS = 1000;

// A YouTube id, or an Internet Archive one ("ia:<item>/<file>"). Nothing else
// is a video we could check: an IPTV channel has no video to report, and the
// id goes on to yt-dlp, so it has to be exactly what it claims.
function isVideoId(id) {
  if (typeof id !== 'string' || id.length > 400 || /[\0\r\n]/.test(id)) return false;
  return /^[A-Za-z0-9_-]{11}$/.test(id) || !!parseArchiveId(id);
}

const text = (v, max) => (typeof v === 'string' ? v.replace(/[\0-\x1f]+/g, ' ').trim().slice(0, max) : '');

// Submit a new report
router.post('/', async (req, res) => {
  const { videoId, channelId, reason } = req.body || {};

  if (!videoId) {
    return res.status(400).json({ error: 'videoId is required' });
  }
  if (!isVideoId(videoId)) {
    return res.status(400).json({ error: 'That is not a video that can be reported' });
  }

  const db = getDb();

  // Check for duplicate pending reports
  const existing = db.data.reports.find(
    (r) => r.videoId === videoId && r.status === 'pending'
  );
  if (existing) {
    return res.json({ ok: true, message: 'Already reported', report: existing });
  }

  // Immediately validate the video — if it's already dead, mark it confirmed
  let status = 'pending';
  try {
    const { valid } = await validateVideo(videoId);
    status = valid ? 'pending' : 'confirmed-dead';
  } catch {
    // Validation error — leave as pending for the cron job to handle
  }

  const report = {
    id: `report-${Date.now()}-${videoId}`,
    videoId,
    channelId: text(channelId, 120) || null,
    reason: text(reason, 500),
    reportedAt: new Date().toISOString(),
    status,
  };

  db.data.reports.push(report);
  // The list is kept, not grown for ever: the oldest settled reports go first
  if (db.data.reports.length > MAX_REPORTS) {
    const settled = (r) => r.status === 'resolved' || r.status === 'dismissed-alive';
    let extra = db.data.reports.length - MAX_REPORTS;
    db.data.reports = db.data.reports.filter((r) => !(extra > 0 && settled(r) && extra--));
    if (db.data.reports.length > MAX_REPORTS) db.data.reports = db.data.reports.slice(-MAX_REPORTS);
  }
  await db.write();

  res.json({ ok: true, report });
});

// List all reports
router.get('/', (req, res) => {
  const db = getDb();
  let reports = db.data.reports;

  if (req.query.status) {
    reports = reports.filter((r) => r.status === req.query.status);
  }

  res.json(reports);
});

// Dismiss a report (admin resolved it manually)
router.delete('/:videoId', async (req, res) => {
  const db = getDb();
  const before = db.data.reports.length;
  db.data.reports = db.data.reports.filter(
    (r) => r.videoId !== req.params.videoId
  );
  await db.write();
  res.json({ ok: true, removed: before - db.data.reports.length });
});

module.exports = router;
module.exports.isVideoId = isVideoId;
module.exports.MAX_REPORTS = MAX_REPORTS;