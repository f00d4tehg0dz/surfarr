# IPTV

SurfArr can carry ordinary IPTV channels next to its own. Point it at an M3U playlist and every channel in it shows up in the lineup, the M3U and the guide, so Plex, Jellyfin and Emby see one tuner with everything on it.

IPTV channels are live: there is no schedule, no commercial breaks and no content filter. SurfArr relays the stream as it comes.

## Adding a playlist

### From the dashboard

Open **Settings → IPTV**.

1. Paste the address of your M3U playlist, and the address of its XMLTV guide if you have one (or several, one per line). If the playlist names its own guide, SurfArr offers to use it.
2. Click **Load channels**. SurfArr reads the playlist and lists what's in it. Nothing is added yet.
3. Search or pick a group, and tick the channels you want. A **Guide** badge marks the channels the guide covers, and **backups** marks channels that come with spare stream addresses.
4. Click **Add to my lineup**. The channels are on your tuner straight away.

Once a source is added, its **Channels** button lists every channel with the guide channel it found and the stream profile it uses. That's where you rename a channel (click its name), fix a channel the guide missed (see [Guide](#guide)), or give one channel its own profile (see [Stream profiles](#stream-profiles)).

### Channel names

Plenty of providers put a country tag on every name: "USA- FXX", "USA | ESPN". Type the tag into **Take out of channel names** (comma separated, so `USA, HD` for both) and it comes off the front or the end of every channel's name, with the dash or bar that went with it: "FXX", "ESPN". Only the ends, so "USA- USA Network" stays "USA Network". To rename a single channel, click its name in the source's **Channels** list.

The guide still looks a channel up by the playlist's own name, so renaming one never loses its listings. Its number and its place in Plex, Jellyfin or Emby stay the same; refresh the guide there to see the new name.

Tick everything and the source follows the playlist, so channels your provider adds later show up too. Tick only some and only those are kept.

Each source can be refreshed, edited (to change your picks or its numbering), switched off or removed from the same page. Prefer JSON? The **JSON** switch on that page takes the same config described below, and you can still preview and pick channels from it.

The IPTV page is only shown to an admin (your local network, or the admin key if you set `ADMIN_TOKEN`), because a playlist address usually has your provider login in it. For the same reason only the host of the address is shown in the list, and the channel list the dashboard and API hand out never includes stream addresses.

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
| `epg` | Optional XMLTV guide, a URL or a file, plain or gzipped. Or a list of up to 5: `["https://…/a.xml", "https://…/b.xml.gz"]`. See [Guide](#guide) |
| `epgMap` | Guide channels picked by hand: `{ "name:rai-1": "Rai1.it" }`. `""` means no guide for that channel. This is what the Channels list in the dashboard writes |
| `profile` | The stream profile for this source: `ffmpeg` (default), `proxy`, `transcode`, or one of your own. See [Stream profiles](#stream-profiles) |
| `profiles` | A profile for single channels: `{ "name:rai-1": "transcode" }` |
| `removeFromNames` | Words taken off the front or the end of every channel's name: `["USA", "HD"]`. See [Channel names](#channel-names) |
| `names` | Names set by hand: `{ "name:usa-espn": "ESPN" }`. This is what renaming a channel in the dashboard writes |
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

- `tvg-id` links the channel to the guide (and `tvg-name` or the channel's name when there is no id), `tvg-logo` is its logo, `tvg-chno` its number and `group-title` its group.
- Request headers a stream needs are picked up wherever the playlist puts them: `#EXTVLCOPT` lines (`http-user-agent`, `http-referrer`, `http-origin`, `http-cookie`), an `#EXTHTTP:{"cookie":"…"}` line, `#KODIPROP:inputstream.adaptive.stream_headers=…`, a `user-agent="…"` attribute, or tacked onto the address Kodi style (`https://…/live.m3u8|User-Agent=…&Referer=…`). A stream profile can set them too.
- Playlists come in a few dialects and all of these are read: attributes in "double" quotes, 'single' quotes or none, `#EXTGRP` for the group, bare lists of addresses with no `#EXTINF`, a byte order mark, Windows line endings, and gzipped playlists.
- **Xtream Codes** providers work through their addresses: the playlist is `http://host:port/get.php?username=…&password=…&type=m3u_plus&output=ts` and the guide is `http://host:port/xmltv.php?username=…&password=…`.
- An **HDHomeRun** (or anything else that hands out MPEG-TS over http) works as a source too: write an `.m3u` with one entry per channel pointing at `http://<tuner ip>:5004/auto/v<channel>`. Antenna TV is interlaced MPEG-2, so give that source a profile with **Deinterlace** on if you watch it in the dashboard or want it converted.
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

With an `epg`, IPTV channels show their real programmes, in Plex, Jellyfin and Emby and in the dashboard ("on now" shows the programme, not just the channel's name). Without one, or for a channel the guide doesn't cover, the guide shows the channel name in one hour blocks so it still lists properly.

### How a channel finds its guide

Playlists and guides rarely agree on ids, so a channel looks for itself three ways, in this order:

1. **By `tvg-id`.** The playlist's `tvg-id` is the guide's channel id. Letter case doesn't matter.
2. **By name.** The channel's name (or `tvg-name`) is the guide channel's id or one of its display names. Plenty of providers leave `tvg-id` empty and key their guide by channel name; this is what makes those work.
3. **By a similar name.** The same, with the country tag in front and the picture quality taken off: `USA  FOX NEWS` finds `US - Fox News HD`. It won't guess further than that. `HBO` does not match `HBO East`, because that would show the wrong times.

The source's row in Settings says how many channels the guide covers. **Channels** shows which guide channel each one got and how it was found.

### Picking the guide channel by hand

For the ones that miss, open **Channels** on the source, click **Pick guide** on the channel and search the guide's own channel list. You can also switch a channel's guide off, or put it back on automatic. Make all your changes, then **Save changes**: SurfArr reads the guide again once and applies them together. What you pick is kept in the source file as `epgMap` and wins over everything else.

### More than one guide

A source can have up to five guides. The first one that has a channel wins and the next ones fill the gaps, so you can put your provider's guide first and a big national guide behind it. One guide being down doesn't cost you the others, and if every guide is down the programmes read last time stay until the server restarts. The source's row tells you when a guide couldn't be read and why.

### What a guide file can be

Plain XMLTV or gzipped (told by the file itself, not its name), of any size. Guides are read as a stream, one programme at a time, and only the programmes of your channels for the next 48 hours are kept, so a national guide with a million programmes costs a few seconds and very little memory. Also fine: single quoted attributes, programmes without a stop time, guides with no channel list, and ISO dates.

## Stream profiles

A profile is how a channel is fetched and handed on. Three come built in:

| Profile | What it does |
|---|---|
| **FFmpeg** | The default. Passes the stream through as it is and converts only when a player can't take it |
| **Proxy** | Hands the provider's MPEG-TS straight to Plex, Jellyfin or Emby with no FFmpeg in between. Lightest on the server, and the fastest to start. It only passes on real MPEG-TS: an HLS address, or anything else, goes through FFmpeg as usual, and so does the dashboard player |
| **Transcode** | Always converts to H.264 + AAC. For streams that stutter, are interlaced, or use a codec your player refuses |

Add your own under **Settings → IPTV → Stream profiles** when a provider needs something particular:

- **User-Agent, Referer and other request headers**, for providers that only answer to a certain player.
- **Picture size and bitrate** when converting, and the **audio bitrate**.
- **Deinterlace**, for antenna tuners and satellite or cable feeds.
- **How long to look at the stream before it starts**: short for a quicker start, long for streams whose sound or picture turns up late.
- **Timeout**, and whether FFmpeg reconnects by itself.

Set a profile for a whole source when you add or edit it, and for single channels in the source's **Channels** list. A channel whose profile has been removed goes back to the default.

Profiles are settings, not FFmpeg flags you type in. A free-form flag could point FFmpeg at files on the server, which is the one thing the playlist rules are there to prevent.

## Keeping it up to date

Playlists and guides are read again at startup, on every sync, and every 6 hours (`IPTV_REFRESH_HOURS`). If a playlist can't be reached, or comes back empty, the channels from last time stay.

Switch a single channel off in the dashboard like any other channel. It stays off through refreshes.

## Limits

- `IPTV_MAX_CHANNELS` (default 500) channels are taken from each playlist. Media servers get slow with thousands of channels, so pick the ones you watch (the dashboard lists up to 5,000 channels of a playlist to choose from).
- IPTV channels play through the tuner and the M3U (Plex, Jellyfin, Emby, IPTV players) and in the dashboard's own player. For the dashboard SurfArr hands the channel to the browser as MP4: H.264 video and AAC sound are passed through untouched, anything else (MPEG-2, HEVC, AC-3…) is converted on the fly, which costs some CPU while you watch. Expect a few seconds of "Tuning" before the picture, more for a channel that has to be converted. A profile with a short look at the stream brings that down. Safari may refuse these streams; Chrome, Edge and Firefox play them.
- Watching in the dashboard uses a tuner and a connection to your provider like any other viewer. If your provider allows one stream at a time, close the dashboard player before tuning in from Plex.
- Each viewer of an IPTV channel is a separate connection to the source. If your provider limits connections, set `TUNER_COUNT` to match.
- Reordering and regrouping channels from the dashboard isn't there yet. Use `channelNumberStart`, `numberOffset` and `group` in the source file.

## Settings

| Variable | Default | What it does |
|---|---|---|
| `IPTV_REFRESH_HOURS` | `6` | How often playlists and guides are read again |
| `IPTV_MAX_CHANNELS` | `500` | Most channels taken from one playlist |
| `IPTV_MAX_PLAYLIST_MB` | `20` | Largest playlist that will be read |
| `IPTV_EPG_MAX_MB` | `500` | Largest guide download. Guides are read as a stream, so this only stops a download that never ends |
| `IPTV_ALLOW_PROTOCOLS` | | Extra stream protocols to allow besides http and https, e.g. `rtmp,udp` |
