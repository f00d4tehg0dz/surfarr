# SurfArr

[![Release](https://img.shields.io/github/v/release/f00d4tehg0dz/surfarr)](https://github.com/f00d4tehg0dz/surfarr/releases)
[![Docker Pulls](https://img.shields.io/docker/pulls/f00d4tehg0dz/surfarr)](https://hub.docker.com/r/f00d4tehg0dz/surfarr)
[![License](https://img.shields.io/github/license/f00d4tehg0dz/surfarr)](LICENSE)

**Retro cable TV, self-hosted.** SurfArr turns YouTube playlists and Internet Archive shows into always-on TV channels by decade and genre. Tune in any time and it's already playing, the same for everyone, just like broadcast TV.

![SurfArr](docs/banner.png)

- **Plex, Jellyfin and Emby** find it as an HDHomeRun tuner, with a full XMLTV guide
- **Any IPTV player** works with the M3U playlist (VLC, TiviMate, IPTV Smarters)
- **40+ channels**: 70s to 20s cartoons, sitcoms, drama and kids, plus Nick at Nite, Fox Kids, Kids WB, MST3K, G4, 24/7 live streams and more
- **Web dashboard** with a TV guide, a CRT-style TV mode, and add-on channel packs
- **One Docker container**, with FFmpeg and yt-dlp built in

## Three ways to use it

| | | |
|---|---|---|
| **Just watch** | Nothing to install. Open [surfarr.tv/watch](https://surfarr.tv/watch.html) and pick a channel | A click |
| **Run your own** | One Docker container. Plex, Jellyfin, Emby, IPTV apps and the SurfArr Player apps watch it like a TV tuner. Channels come from the free SurfArr API, already set up | About 10 minutes |
| **Make it yours** | Add-on channel packs, your own channels from YouTube and archive.org links, IPTV, or [your own API](https://github.com/f00d4tehg0dz/surfarr/wiki/Self-Hosting-the-API) | As long as you like |

New to this? **[Getting started](https://github.com/f00d4tehg0dz/surfarr/wiki/Getting-Started)** walks through all three, step by step, with pictures.

## Screenshots

| | |
|---|---|
| ![What's on now, and the addresses for your TV apps](docs/images/dashboard-on-now.jpg) | ![TV Mode](docs/images/dashboard-tv-mode.jpg) |
| **On Now**: every channel, what's playing, and the tuner addresses to copy | **TV Mode**: a full-screen CRT TV in the browser. Arrow keys change channel |
| ![The TV guide](docs/images/dashboard-guide.jpg) | ![The plugin store](docs/images/dashboard-plugins.jpg) |
| **TV Guide**: the next 24 hours on every channel | **Plugins**: channel packs, one click to install |
| ![Making your own channel](docs/images/dashboard-my-channels.jpg) | ![The watch page on surfarr.tv](docs/images/watch-online.jpg) |
| **My channels**: paste links, get a channel | **surfarr.tv/watch**: the same channels with nothing to install |

## Quick start

```yaml
# docker-compose.yml
services:
  surfarr:
    image: f00d4tehg0dz/surfarr:latest
    container_name: surfarr
    restart: unless-stopped
    network_mode: host            # lets Plex/Jellyfin find the tuner on their own
    volumes:
      - retroarr-db:/app/server/db
    environment:
      - TZ=America/New_York
      - REMOTE_API_URL=https://retroarr-api.f00d.me

volumes:
  retroarr-db:
```

```bash
docker compose up -d
```

Open `http://<your-ip>:8888`, give the first sync a minute, then add the tuner in your media server. The dashboard's home page has all three addresses with copy buttons:

| | |
|---|---|
| Tuner (HDHomeRun) | `http://<your-ip>:8888` |
| Guide (XMLTV) | `http://<your-ip>:8888/epg.xml` |
| Playlist (M3U) | `http://<your-ip>:8888/lineup.m3u` |

On Windows or macOS (Docker Desktop), use `ports: ["8888:8888"]` instead of host networking and add the tuner by URL.

`latest` follows the newest release. To stay on one version, pin a tag such as `f00d4tehg0dz/surfarr:2.1.2` (or `ghcr.io/f00d4tehg0dz/surfarr:2.1.2`). See [Releases](https://github.com/f00d4tehg0dz/surfarr/releases) for what changed.

## Watching without a media server

SurfArr Player apps watch SurfArr directly, like a TV. They find the server on your network, list the channels with what's on now and next, and change channel with a swipe or a remote. Get them from [Releases](https://github.com/f00d4tehg0dz/surfarr/releases):

| | | |
|---|---|---|
| Windows | `player/` | Rust (Tauri). Installer, tag `player-v*` |
| Android, Android TV | `player-android/` | Kotlin, ExoPlayer. APK, tag `android-v*` |
| iPhone, iPad | `player-ios/` | SwiftUI, AVPlayer. `.ipa`, tag `ios-v*` |

They need SurfArr 2.1.19 or newer.

**No server?** Each app has **Watch without a server** on its first screen. It plays the SurfArr channels straight from the internet, the same ones as [surfarr.tv/watch](https://surfarr.tv/watch.html), with nothing to install or set up. You can switch to your own server any time.

## Docs

The [wiki](https://github.com/f00d4tehg0dz/surfarr/wiki) covers everything else:

- [Getting started](https://github.com/f00d4tehg0dz/surfarr/wiki/Getting-Started): the three ways to use SurfArr, in plain steps with pictures
- [Installation](https://github.com/f00d4tehg0dz/surfarr/wiki/Installation): Docker, NAS, manual install, and upgrading from RetroArr
- [Connecting your media server](https://github.com/f00d4tehg0dz/surfarr/wiki/Connecting-Media-Servers)
- [Configuration](https://github.com/f00d4tehg0dz/surfarr/wiki/Configuration): every environment variable
- [Self-hosting the API](https://github.com/f00d4tehg0dz/surfarr/wiki/Self-Hosting-the-API): run your own channel source with MongoDB, alone or next to the public one
- [Channels](https://github.com/f00d4tehg0dz/surfarr/wiki/Channels), [Dashboard](https://github.com/f00d4tehg0dz/surfarr/wiki/Dashboard), [Plugins](https://github.com/f00d4tehg0dz/surfarr/wiki/Plugins), [Commercials](https://github.com/f00d4tehg0dz/surfarr/wiki/Commercials), [IPTV](https://github.com/f00d4tehg0dz/surfarr/wiki/IPTV)
- [Troubleshooting](https://github.com/f00d4tehg0dz/surfarr/wiki/Troubleshooting)

Coming from RetroArr? Change the image to `f00d4tehg0dz/surfarr:latest` and keep the `retroarr-db` volume. Your channels and tuner carry over.

## Contributing

Pull requests are welcome: bug fixes, UI work, and especially new channel packs (see [Plugins](https://github.com/f00d4tehg0dz/surfarr/wiki/Plugins)). For development, run `npm run dev` in both `server/` and `client/`.

## License

[GPL-3.0](LICENSE)
