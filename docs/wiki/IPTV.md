# IPTV

SurfArr can carry ordinary IPTV channels next to its own. Point it at an M3U playlist and every channel in it shows up in the lineup, the M3U and the guide, so Plex, Jellyfin and Emby see one tuner with everything on it.

IPTV channels are live: there is no schedule, no commercial breaks and no content filter. SurfArr relays the stream as it comes.

## Adding a playlist

### From the dashboard

Open **Settings → IPTV**.

1. Paste the address of your M3U playlist, and the address of its XMLTV guide if you have one. If the playlist names its own guide, SurfArr offers to use it.
2. Click **Load channels**. SurfArr reads the playlist and lists what's in it. Nothing is added yet.
3. Search or pick a group, and tick the channels you want. A **Guide** badge marks the channels the guide covers, and **backups** marks channels that come with spare stream addresses.
4. Click **Add to my lineup**. The channels are on your tuner straight away.

Tick everything and the source follows the playlist, so channels your provider adds later show up too. Tick only some and only those are kept.

Each source can be refreshed, edited (to change your picks or its numbering), switched off or removed from the same page. Prefer JSON? The **JSON** switch on that page takes the same config described below, and you can still preview and pick channels from it.

The IPTV page is only shown to an admin (your local network, or the admin key if you set `ADMIN_TOKEN`), because a playlist address usually has your provider login in it. For the same reason the address is shortened on screen, and the channel list the dashboard and API hand out never includes stream addresses.

### With a file

The dashboard writes a small `.json` file in your `plugins/` folder (in Docker that's on the db volume, the same place installed plugins live). You can write the same file by hand:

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
| `include` | Only these channels: a list of `tvg-id`s or channel names, e.g. `["rai1.it", "Rai 2"]`. Leave it out for the whole playlist. This is what ticking channels in the dashboard writes |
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

- `IPTV_MAX_CHANNELS` (default 500) channels are taken from each playlist. Media servers get slow with thousands of channels, so pick the ones you watch (the dashboard lists up to 5,000 channels of a playlist to choose from).
- IPTV channels play through the tuner and the M3U (Plex, Jellyfin, Emby, IPTV players) and in the dashboard's own player. For the dashboard SurfArr hands the channel to the browser as MP4: H.264 video and AAC sound are passed through untouched, anything else (MPEG-2, HEVC, AC-3…) is converted on the fly, which costs some CPU while you watch. Expect a few seconds of "Tuning" before the picture. Safari may refuse these streams; Chrome, Edge and Firefox play them.
- Watching in the dashboard uses a tuner and a connection to your provider like any other viewer. If your provider allows one stream at a time, close the dashboard player before tuning in from Plex.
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
