# Dashboard

The dashboard lives at `http://<your-ip>:8888`. The sidebar has six pages.

## On Now

![The On Now page](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-on-now.jpg)

The home page shows what's playing on every channel right now, grouped into decade channels, curated (themed) channels, live channels and your own custom channels. You can filter by decade or genre.

The **Hook up your TV app** box has copy buttons for the Tuner, Guide (XMLTV) and M3U URLs, ready to paste into Plex, Jellyfin, Emby or an IPTV player.

Click a channel to open its page, which has:

- the episode playing now and what's coming up
- **Watch now**, to play it right in the browser
- **Turn channel on/off**
- the **Shuffle** and **Commercial breaks** switches
- the channel's stream URL, for testing in VLC

![A channel's page](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-channel.jpg)

## TV Guide

![The TV guide](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-guide.jpg)

This is a classic grid guide of the next 24 hours across every channel. Click a listing to see its details and stream URL, or to tune in.

## TV Mode

![TV Mode](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-tv-mode.jpg)

TV Mode is a full-screen, CRT-style TV in the browser, also available at `http://<your-ip>:8888/tv`. It's the quickest way to channel-surf.

| Key | Does |
|---|---|
| ↑ / Page Up | Channel up |
| ↓ / Page Down | Channel down |
| 0 to 9 | Type a channel number, like a remote |

The **CRT** switch in the corner turns the old TV set, the scanlines and the static off, for just the picture. The TV guide has the same switch. Each browser remembers its choice.

You can also narrow the dial to a single decade. In the browser, YouTube episodes play through YouTube's embedded player and Internet Archive episodes play directly. Your media server uses the tuner instead.

## Plugins

![The plugin store](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-plugins.jpg)

Plugins is the add-on store: community channel packs you can install with one click. Search, click **Install**, and the channel joins your lineup straight away (channels 600+). See [Plugins](Plugins).

## Settings

![Settings](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-settings.jpg)

- **Access**: enter your admin key here if you've set `ADMIN_TOKEN` (see [Configuration](Configuration#security)).
- **Status**: when the last sync ran and how many channels are active.
- **Channel sources**: the API addresses the lineup comes from, one per line (default `https://retroarr-api.f00d.me`). Add [your own API](Self-Hosting-the-API) to use it instead of the public one or next to it. Each source shows whether it's online.
- **Device Name**: the tuner name your media server shows.
- **Stream Quality**: 360p, 480p, 720p or 1080p.
- **Tuner Count**: how many channels can stream at once.
- **My channels** (its own tab): make a channel from your own YouTube and archive.org links without touching any files. See [Plugins](Plugins).

  ![My channels](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-my-channels.jpg)
- **Backup**: download one file with your whole setup (settings, which channels are on, My channels, plugins, IPTV sources and stream profiles) and restore it on another machine or after a rebuild. It keeps the tuner's id, so Plex, Jellyfin and Emby see the same tuner; restart SurfArr after a restore for that to take effect. The file contains your IPTV playlist addresses, so keep it private.
- **IPTV** (its own tab): add channels from an M3U playlist. Paste the address, load the channels, tick the ones you want. Each source's **Channels** list is where you pick a guide channel by hand or give a channel its own stream profile, and **Stream profiles** at the bottom is where you add your own. See [IPTV](IPTV).
- **Data Sync**: **Sync Now** pulls the latest lineup immediately instead of waiting for the nightly sync.

## Report

Found a broken, geo-blocked or wrong video? Paste its YouTube link or ID, optionally pick the channel, add a reason, and submit. Reported videos are re-checked during the nightly cleanup and removed if they're really dead.
