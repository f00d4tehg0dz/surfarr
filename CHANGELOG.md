# Changelog

All notable changes to SurfArr. Docker images: `f00d4tehg0dz/surfarr:<version>` on Docker Hub and `ghcr.io/f00d4tehg0dz/surfarr:<version>`.

## [Unreleased]

### Added
- **IPTV channels.** Put a small `.json` with an M3U playlist address in your plugins folder and its channels join the lineup, the M3U and the guide next to the SurfArr ones. Reads `tvg-id`, `tvg-name`, `tvg-logo`, `tvg-chno` and `group-title`, takes HLS and MPEG-TS streams, and can import an XMLTV guide for them. List a channel more than once and the extra addresses are failovers. Each playlist gets its own number range and a channel keeps its number between refreshes. Playlists are read again every 6 hours. See the new IPTV wiki page (#14).
- **IPTV channels play in the dashboard.** The player, the guide preview and TV mode showed "No signal" for IPTV channels, they only worked in Plex, Jellyfin, Emby and IPTV apps. The server now hands the channel to the browser as MP4 (`/stream/<id>?format=mp4`), passing H.264/AAC through and converting anything else.
- **IPTV tab in Settings.** Add IPTV from the dashboard: paste an M3U address (and a guide address, or use the one the playlist names), load the channels, search or filter by group, tick the ones you want and add them to your lineup. Sources can be refreshed, edited, switched off and removed there, and there's a JSON box if you'd rather paste a config. A source file can now list `"include"` to keep only some channels of a playlist.
- **Commercials and bumpers from playlists.** A plugin can name YAML lists for its commercials and for its bumpers (`"commercials": [...]`, `"bumpers": [...]`), YouTube or archive.org, and a break plays bumper, commercials, bumper between episodes. `COMMERCIALS_YAML` and `BUMPERS_YAML` do the same for every channel with commercial breaks on. Your own clips folder still works and is the fallback (#13).
- Unit tests for the server and the API (`npm test` in `server/` and `api-server/`), run on every push before the images build.
- **archive.org in plugin lists.** A line in a plugin's YAML can now be an Internet Archive item, collection or search, not only YouTube. Every MP4 in it becomes an episode, so you can build a channel from your own uploads. Works for plugins you install or write yourself and for `import-plugins.js` on a self-hosted API.
- The channel packs list their Internet Archive shows as real sources now (Kids WB was empty without them). Unsolved Mysteries gets two Archive sets for episodes YouTube hides behind an age check.
- **Toonami** channel pack in the Plugin Store: full broadcast blocks with the bumpers and commercials. Now with the Toonami Rising Sun playlist as a second source of blocks.
- **Music video channels.** A plugin can set `"category": "Music Videos"` (or Commercials, Bumpers, Theme Songs, Trailers) in its config so short videos aren't filtered out as clips. The log now tells you when a channel is being emptied for that reason (#9).

### Changed
- Self-hosted API: `import-live.js` switches off a live channel when its line is taken out of `live-channels.yaml`. Before, the channel stayed on the air until you removed it from the database by hand.
- The lineup, the M3U and the guide now share one rule for which channels are on the air, so they can't disagree.
- Working out what's playing no longer looks up a module on every request. On a slow or network disk that was most of the cost of a dashboard refresh.
- Two plugins asking for the same channel number: the one whose file name comes first wins, on every system.

### Fixed
- A playlist served gzipped is read properly.
- IPTV stream addresses (which usually carry your provider login) were in the channel list the API hands out without an admin key. They stay on the server now.
- The Settings page never showed the version number.
- Live channels whose stream only offers separate video and audio (Warner Bros. Classics) failed with "Requested format is not available". They play now (#10).
- The MTV Classics and 80s/90s Commercials packs were filtered down to nothing when synced from their lists.
- Self-hosted API: `import-live.js` marked a live channel offline whenever YouTube gave no answer about it. Only a stream YouTube reports as ended goes offline now, and `--prune` retires the ones that are gone for good.

## [2.1.2] - 2026-11-19

### Added
- **Self-hosted API.** The API server that feeds SurfArr its channels is now in this repo under `api-server/`, with MongoDB and Docker. Run your own, drop your playlist lists in a folder, import them, and a channel turns on as soon as it has episodes. Image: `f00d4tehg0dz/surfarr-api`.
- **More than one channel source.** `REMOTE_API_URL` takes several addresses separated by commas, so you can use the public API, your own, or both at once. Lineups and episodes are combined, the first address wins when two disagree, and if one API is down its channels stay on with what was last synced.
- **Channel sources in Settings.** Edit the list in the dashboard, one address per line, and see which sources are online. Saving a new list starts a sync.
- `docker/docker-compose.selfhosted.yml` runs SurfArr, the API and MongoDB as one stack.
- A wiki page: Self-Hosting the API.
- **Channel logos and programme pictures.** The guide (`/epg.xml`) and the M3U now carry a logo for every channel and a thumbnail for every programme, so Emby, Jellyfin, Plex and IPTV players stop showing blank tiles. Logos are drawn by SurfArr at `/logo/<channel-id>.png`.
- Guide categories (Movie, Children, Series and so on), so media servers file programmes under the right tab.

### Changed
- Plugin channels that live on an API are picked up on every sync, not only at startup.
- **Sync Now** always asks the API again. Before, a second sync within a day could reuse the earlier answer for the decade channels.

### Fixed
- The API address in Settings was saved but never used. It works now.
- **Plugin store: the list files were missing.** Most packs in `plugin-repo/` had no YAML file, so installing them failed. Every pack now has its list and config. Classic Nickelodeon, MTV Classics and Saturday Morning Cartoons installed but never showed up because their channel numbers were in the reserved range; they have new numbers. Unsolved Mysteries no longer shares a number with MST3K, and Nickelodeon 2000s is gone until it has a list.
- SurfArr now identifies itself to the API (`SurfArr/<version>`), and when Cloudflare turns it away with a bot challenge the log says so instead of "unreachable (403)" (#4).
- The version shown at startup and in Settings said 2.1.0 on the 2.1.1 tag (#4).
- Emby: the tuner lineup now says the streams are H.264 / AAC instead of leaving Emby to assume MPEG-2.
- A `#` line in a plugin's YAML is a comment. Before, a commented-out line with a link in it was still imported.

## [2.1.0] - 2026-11-07

### Added
- **Reverse proxy support.** Set `ADVERTISE_URL` (for example `https://surfarr.example.com`) and the tuner's discovery, lineup, M3U playlist and SSDP / HDHomeRun announcements all point at that address instead of `http://<LAN IP>:8888`. Leave it unset to keep the old behavior. Thanks [@shopsD](https://github.com/shopsD) (#2).
- **70s Movies and 80s Movies** channels are on.

### Fixed
- HDHomeRun UDP discovery replies advertised `undefined` as the base URL after the reverse proxy change; they now use the same address as `discover.json`.
- A trailing `/` on `ADVERTISE_URL` no longer produces `//` in stream and lineup URLs.

## [2.0.0] - 2026-10-11

The first tagged release, and the first under the SurfArr name (formerly RetroArr).

### Upgrading from RetroArr
- Change your image to `f00d4tehg0dz/surfarr:latest` (or pin `:2.0.0`). The old `retroarr:latest` tag still gets updates for now.
- Keep the `retroarr-db` volume name. Your settings, channels and tuner ID carry over, and Plex / Jellyfin / Emby see the same tuner.

### Added
- **Internet Archive episodes** play alongside YouTube on the same channels, so shows YouTube doesn't have can still air.
- **Seven more decade channels**: 70s Sitcoms, 70s Drama, 70s Kids, 80s Sitcoms, 80s Drama, 90s Sitcoms and 00s Drama.
- **Themed channels**: G4 (107) and Reality TV (108), alongside Nick at Nite, Fox Kids, Kids WB, Disney Afternoon, MST3K and more.
- **House rules** for the whole lineup: English only, no compilations, nothing under 15 minutes (Cartoons and Kids 6, Talk TV 5; adjustable with `HOUSE_RULE_MIN_MINUTES`).
- **Redesigned dashboard** with TV Guide / cable-box styling, a CRT-style TV mode, and the version number on the Settings page.
- **Rate limits** on plugin installs, the debug tools and dashboard page loads. Streams, the M3U, the guide and the tuner are never throttled.
- **A wiki** covering installation, media servers, channels, the dashboard, plugins, commercials, configuration and troubleshooting.

### Changed
- Renamed from RetroArr to SurfArr, with a new logo, and a short README that points to the wiki.
- Smarter content filtering: better show-name and episode matching, long "Full Episodes" uploads treated as compilations, and English dubs kept.
- Live channels re-check on tune instead of trusting a stale offline flag.
- React Router 7 and the newest Vite build tooling for the dashboard.
- Background jobs (3 AM sync, 4 AM cleanup, hourly guide refresh) run on a small built-in scheduler.
- `npm run dev` uses Node's built-in `--watch` instead of nodemon.

### Security
- Every state-changing API call needs your local network or `ADMIN_TOKEN`.
- Dependency cleanup: axios, node-cron, nodemon and uuid removed, all other dependencies updated. `npm audit` on the server reports 0 vulnerabilities.
- The CI workflow runs with read-only repository permissions.

### Fixed
- [Private video] and [Deleted video] placeholders are never cached.
- Settings → Sync Now shows how many channels were updated again.

## [1.1.0] - 2026-09-14

Linux/Docker fixes, live channels, the first content filter, and the lineup driven by the SurfArr API.

[2.0.0]: https://github.com/f00d4tehg0dz/surfarr/releases/tag/v2.0.0
[1.1.0]: https://github.com/f00d4tehg0dz/surfarr/commit/HEAD
