# IPTV

SurfArr can carry ordinary IPTV channels next to its own. Point it at an M3U playlist and every channel in it shows up in the lineup, the M3U and the guide, so Plex, Jellyfin and Emby see one tuner with everything on it.

IPTV channels are live: there is no schedule, no commercial breaks and no content filter. SurfArr relays the stream as it comes.

## Adding a playlist

Create a small `.json` file in your `plugins/` folder (in Docker that's on the db volume, the same place installed plugins live):

`plugins/italy.json`

```json
{
  "name": "Italian TV",
  "iptv": "https://example.com/italy.m3u",
  "epg": "https://example.com/italy.xml.gz",
  "channelNumberStart": 1000
}
```

Then run a sync (*Settings → Sync Now*) or restart. One file per playlist, as many as you like.

| Key | What it does |
|---|---|
| `iptv` | The playlist. A URL, or the name of an `.m3u` file in the same folder |
| `name` | What the source is called in the log, and the group for channels with no `group-title` |
| `epg` | Optional XMLTV guide, a URL or a file, plain or gzipped. Programmes are matched to channels by `tvg-id` |
| `channelNumberStart` | Where this playlist's channel numbers begin. Default 1000 |
| `numberOffset` | Use the playlist's own numbers (`tvg-chno`) plus this. `1000` turns channel 7 into 1007 |
| `keepNumbers` | `true` uses the playlist's own numbers as they are |
| `group` | Put every channel from this playlist in one group, whatever the playlist says |
| `enabled` | `false` takes the whole playlist out of the lineup without deleting the file |

### Channel numbers

Give each playlist its own range so they can't collide with each other or with the built-in channels (1 to about 250, plugins from 600):

```
1 - 999        SurfArr channels and plugins
1000 - 1999    Italian TV      ("channelNumberStart": 1000)
2000 - 2999    Japanese TV     ("channelNumberStart": 2000)
```

A channel keeps its number once it has one. A playlist that reorders itself, or drops a channel for a day, doesn't shuffle your lineup, which matters because Plex and Emby map their guide by channel number. If a number is already taken by a built-in channel, the IPTV channel is moved to the next free number from 600 and the log says so.

## What is read from the playlist

```
#EXTM3U
#EXTINF:-1 tvg-id="rai1.it" tvg-name="Rai 1" tvg-logo="https://example.com/rai1.png" tvg-chno="1" group-title="Italia",Rai 1
#EXTVLCOPT:http-user-agent=Mozilla/5.0
https://example.com/rai1/index.m3u8
```

- `tvg-id` links the channel to the guide, `tvg-logo` is its logo, `tvg-chno` its number and `group-title` its group.
- `#EXTVLCOPT` lines for `http-user-agent`, `http-referrer` and `http-origin` are sent with the request, for streams that need them.
- HLS (`.m3u8`) and MPEG-TS streams over http and https are supported. DASH goes through the same path but hasn't been tested.
- Other kinds of address (`rtmp://`, `udp://`, local files) are ignored. To allow more, set `IPTV_ALLOW_PROTOCOLS=rtmp,udp`. Local files are never allowed.

## Failover

List the same channel more than once and the extra entries become backups. Entries count as the same channel when they share a `tvg-id` (or the same name, when there is no id):

```
#EXTINF:-1 tvg-id="rai1.it",Rai 1
https://main.example.com/rai1.m3u8
#EXTINF:-1 tvg-id="rai1.it",Rai 1 (backup)
https://backup.example.com/rai1.m3u8
```

When a stream won't start or drops out, SurfArr moves to the next address and comes back round to the first. A stream that won't relay as it is gets one more try as a transcode.

## Guide

With an `epg`, IPTV channels show their real programmes. Without one, or for a channel the guide doesn't cover, the guide shows the channel name in one hour blocks so it still lists properly in Plex, Jellyfin and Emby.

## Keeping it up to date

Playlists and guides are read again at startup, on every sync, and every 6 hours (`IPTV_REFRESH_HOURS`). If a playlist can't be reached, or comes back empty, the channels from last time stay.

Switch a single channel off in the dashboard like any other channel. It stays off through refreshes.

## Limits

- `IPTV_MAX_CHANNELS` (default 500) channels are taken from each playlist. Media servers get slow with thousands of channels, so trim big playlists down to what you watch.
- IPTV channels play through the tuner and the M3U (Plex, Jellyfin, Emby, IPTV players). They don't play in the dashboard's browser player.
- Each viewer of an IPTV channel is a separate connection to the source. If your provider limits connections, set `TUNER_COUNT` to match.
- Reordering and regrouping channels from the dashboard isn't there yet. Use `channelNumberStart`, `numberOffset` and `group` in the source file.

## Settings

| Variable | Default | What it does |
|---|---|---|
| `IPTV_REFRESH_HOURS` | `6` | How often playlists and guides are read again |
| `IPTV_MAX_CHANNELS` | `500` | Most channels taken from one playlist |
| `IPTV_MAX_PLAYLIST_MB` | `20` | Largest playlist that will be read |
| `IPTV_EPG_MAX_MB` | `60` | Largest guide file that will be read |
| `IPTV_ALLOW_PROTOCOLS` | | Extra stream protocols to allow besides http and https, e.g. `rtmp,udp` |
