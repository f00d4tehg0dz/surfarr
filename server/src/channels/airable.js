'use strict';

// One definition of "this channel has something to show", shared by the
// tuner lineup, the M3U and the guide so the three can never disagree.

function hasContent(ch) {
  if (!ch) return false;
  // IPTV: a direct stream URL, no video list
  if (ch.isIptv) return Array.isArray(ch.streamUrls) && ch.streamUrls.length > 0;
  // YouTube live: the current stream ID
  if (ch.isLive) return !!ch.liveVideoId;
  return Array.isArray(ch.cachedVideos) && ch.cachedVideos.length > 0;
}

function isAirable(ch) {
  return !!ch && !!ch.enabled && hasContent(ch);
}

module.exports = { hasContent, isAirable };
