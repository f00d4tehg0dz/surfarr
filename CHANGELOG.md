# Changelog

All notable changes to SurfArr. Docker images: `f00d4tehg0dz/surfarr:<version>` on Docker Hub and `ghcr.io/f00d4tehg0dz/surfarr:<version>`.

## [Unreleased]

## [2.1.20]

### Added
- **IPTV channel names.** "Take out of channel names" on an IPTV source takes words like a country tag off the front or the end of every channel's name: with `USA`, "USA- FXX" becomes "FXX". Single channels can be renamed in the source's Channels list. The guide still matches on the playlist's own name, and a channel keeps its number. In a source file: `removeFromNames` and `names`.
- **CRT on/off** in TV mode and the TV guide, and on the surfarr.tv watch page: switch off the old TV set, the scanlines and the static between channels for just the picture. Remembered in the browser.

### Fixed
- The dashboard's copy buttons (tuner, guide and playlist addresses) copied nothing when the dashboard was opened at `http://<server>:8888`: browsers only offer their clipboard API on https or localhost. They now copy there too, and if a browser still refuses, the address is selected so Ctrl+C copies it.
- The "on now" ticker in the top bar ran far too fast. It now moves at a steady reading pace, however many channels are in it.

### Changed
- The SurfArr logo is the icon of all three apps: the Windows installer and window, the Android launcher (an adaptive icon, so it fits every launcher's shape) and Android TV banner, and the iPhone and iPad home screen. `branding/make-icons.py` makes them all from `branding/logo-square-512.png`. Windows 1.0.2, Android 1.0.2, iOS 1.0.1.

## [2.1.19]

### Added
- **SurfArr Player for Windows** (`player/`), written in Rust. It finds your SurfArr server on the network, shows the channels with what's on now and next, and plays them. A workflow builds and signs the installer and attaches it to a release for a `player-v*` tag.
- **SurfArr Player for Android** (`player-android/`), a native app for phones, tablets and Android TV. Finds the server, channel list with now and next, swipes or the remote to change channel, the number keys to go straight to one. A workflow tests and builds it, signs it with your key when it's set up, and attaches the APK and Play Store bundle to a release for an `android-v*` tag.
- **SurfArr Player for iPhone and iPad** (`player-ios/`), a native SwiftUI app. Finds the server on the home network, channel list with search and now and next, swipes to change channel, AirPlay. It plays SurfArr's channels as HLS. A workflow tests and builds it, signs it when the Apple signing secrets are set up, and attaches the .ipa to a release for an `ios-v*` tag.
- **Channels as HLS**: `/hls/<channel>.m3u8`, for players that only take HLS (iPhone, iPad, Apple TV, Safari). The same stream a tuner gets, cut into pieces at keyframes and kept in memory. A viewing uses a tuner like any stream and ends once nothing has asked for it for 30 seconds, or when the player says it's done (`DELETE /hls/s/<viewing>`).
- `/stream/<channel>?timeline=continuous`: the stream with its clock kept running across the joins between videos. Each video used to start its clock at zero again, which Plex, Jellyfin and Emby cope with but a player reading the stream itself does not: it stalled at every new video. Tuners and media servers get the stream as before.

## [2.1.18] - 2026-12-21

### Fixed
- **The guide and the channel disagreed every evening.** The episode order was reshuffled at midnight UTC (7 pm in New York), under a position that was still counted the old way. Every channel cut from the middle of one video to the middle of another, and the guide, laid out with the old order, was wrong from then on. The order now changes only when a channel has played its whole list, at the moment the last video ends, so nothing happens at midnight.
- **The guide is built from the same schedule the stream plays from.** It follows a channel into its next order as well, where it used to repeat the old one.
- **A long viewing session stays on the guide.** The stream used to follow a list made when you tuned in. It now asks the schedule at every video: the next one starts from its beginning when it's on time or up to 30 seconds late, and a channel that has fallen further behind (a stall, a slow video) rejoins the guide where it is. Channels with commercial breaks keep their shows whole instead, since breaks take time the guide doesn't have.
- Tuning in no longer starts a few seconds behind: the time it took to find the video is added to where it starts.
- **Shuffle switched off did nothing.** The switch was saved and shown but every channel was shuffled anyway. Off now plays the list in the order it is listed.

### Changed
- What's on each channel changes once when you update, because the order is worked out a new way. Refresh the guide in Plex, Jellyfin or Emby after updating.

## [2.1.17] - 2026-12-20

### Fixed
- **IPTV channels that sat on "Connecting to the channel…" with the log full of `non-existing PPS 0 referenced`.** A provider hands a stream over from wherever it is, and there is no picture until the next keyframe. On channels whose keyframes are far apart the quick look ended before one arrived, the picture was then passed through without its details and FFmpeg gave up at once, and only a third connection to the provider got anywhere. Now such a channel is converted on the first go and waits for its keyframe: one look and one connection, however long the keyframe takes.
- The decoder's complaints while it waits (`non-existing PPS`, `no frame!` and the like, hundreds of lines) are one line in the log now.
- The player says it's waiting for the channel's picture when tuning takes more than a few seconds, so it doesn't look stuck.

## [2.1.16] - 2026-12-20

### Added
- **Check links before you save a channel.** My channels has a Check links button: it reads each link and says how many videos it has and how many fit the kind of channel you picked, so an empty or wrong playlist shows up before the channel is made.
- **Commercial breaks from the My channels form.** Paste links for commercials and for bumpers and the channel plays them between episodes. Before this it meant editing the channel's `.json` by hand. Things added to the file by hand are kept when the channel is saved from the dashboard again.
- **YouTube channel pages as a source.** A My channels link can be `youtube.com/@name` (or a `/channel/`, `/c/` or `/user/` address): everything that channel has uploaded.
- **Backup and restore.** Settings has a Backup box: download one file with your settings, which channels are on, My channels, plugins, IPTV sources and stream profiles, and restore it on another machine or after a rebuild. It keeps the tuner's id so your TV apps see the same tuner. The file contains your IPTV addresses, keep it private.
- **`/device.xml`.** The tuner now serves a UPnP device description, like a real HDHomeRun.

### Changed
- Network discovery (SSDP) points at `/device.xml` now, not `/discover.json`. Anything that follows the announcement expects the XML description there.

## [2.1.15] - 2026-12-20

### Added
- **Make your own channel in the dashboard.** Settings has a new My channels tab: name a channel, give it a number, say what's on it and paste YouTube playlists, single videos or archive.org links, one per line. It joins the lineup and starts fetching its videos, and you can edit or remove it there. Before this a custom channel meant writing a `.json` and a `.yaml` in the plugins folder by hand. What it makes is still an ordinary plugin, so those files can be edited later.

## [2.1.14] - 2026-12-20

A review of the whole project: bugs fixed across the server and the API, and tests for every part of it.

### Added
- Unit tests for the server and the API (`npm test` in `server/` and `api-server/`), run on every push before the images build. They now cover every module: the whole web app and its admin guard, settings, reports and cleanup, the plugin repository (and every line of the lists that ship in it), tuner discovery, finding yt-dlp and FFmpeg, the lineup-from-API logic, every public API route over a stand-in database, the rate limits, the nightly maintenance sweep and the import helpers.
- Unit tests for the dashboard's logic (`npm test` in `client/`), and a check that catches source text Tailwind would turn into broken CSS before it breaks the image build.

### Changed
- CI only logs in to Docker Hub and pushes images where the Docker Hub secrets exist, so a fork or a copy without them tests and builds instead of failing at the login step.

### Fixed
- **API: anyone could take videos off the air.** `PATCH /videos/<id>/dead` marked a video dead on the caller's word, for good, and it is open to the internet. A report is now only a hint: the API checks the video at YouTube or the Internet Archive and only marks it dead when it is really gone. Plugin-channel videos can be reported too.
- **API: stack traces leaked when `NODE_ENV` wasn't set.** An unset `NODE_ENV` counted as development, so error answers carried a stack trace. They're only sent with `NODE_ENV=development` now.
- A request with a body that isn't valid JSON got an HTML error page from the server (with a stack trace outside Docker). It gets a JSON error. Unknown addresses under `/api` and `/stream` answer in JSON for every method, not just GET.
- A promise nobody was waiting on could take the whole server down. It's logged and the server stays up.
- The server stops its FFmpeg processes when it shuts down.
- **Settings:** a stream quality of `constructor` (or any other built-in object key) was accepted. A device name is checked now too: 1 to 60 characters of plain text.
- **Plugins page:** IPTV sources showed up in the installed plugins list, and could be deleted from it. Fetching the plugin repository had no timeout and no size limit. Uninstalling a pack that's no longer in the repository left its list file behind.
- **Reports:** only real video ids can be reported (an IPTV channel's id was passed on to yt-dlp). The list is capped at 1000 and settled reports are dropped after 30 days. The nightly cleanup's "checked" count was multiplied by the number of channels.
- `/api/debug/stream/<id>` told IPTV channels to "run a sync" for a stream ID they never have.
- A stray `%` in a hand-typed archive.org address stopped the plugin's sync.
- **Fox Kids was missing Power Rangers Zeo and Turbo.** Their two lines in the list were YouTube "show" page links, which the sync skipped without a word. The list now has the plain playlist links, a show page link (`youtube.com/show/VL...`) is read as its playlist from here on, and a list line starting with `http://` is no longer skipped either.
- A commercial file ffprobe can't get through no longer holds up the break (10 second limit).
- `GET /videos/channel/<id>/slim` on the API returned more than the id and duration.
- **API: the nightly check gave up as soon as YouTube pushed back.** When YouTube started refusing requests only one of the workers paused, the others ran on into the same wall and the sweep stopped within seconds. Now they all wait out the pause, then carry on.
- **API: the nightly check drifted later every day** by however long the run took. It aims at `MAINTENANCE_HOUR` again after each run.

## [2.1.13] - 2026-12-18

Everything released from 2.1.3 to 2.1.13.

### Added
- **IPTV channels.** Put a small `.json` with an M3U playlist address in your plugins folder and its channels join the lineup, the M3U and the guide next to the SurfArr ones. Reads `tvg-id`, `tvg-name`, `tvg-logo`, `tvg-chno` and `group-title`, takes HLS and MPEG-TS streams, and can import an XMLTV guide for them. List a channel more than once and the extra addresses are failovers. Each playlist gets its own number range and a channel keeps its number between refreshes. Playlists are read again every 6 hours. See the new IPTV wiki page (#14).
- **IPTV channels play in the dashboard.** The player, the guide preview and TV mode showed "No signal" for IPTV channels, they only worked in Plex, Jellyfin, Emby and IPTV apps. The server now hands the channel to the browser as MP4 (`/stream/<id>?format=mp4`), passing H.264/AAC through and converting anything else.
- **IPTV tab in Settings.** Add IPTV from the dashboard: paste an M3U address (and a guide address, or use the one the playlist names), load the channels, search or filter by group, tick the ones you want and add them to your lineup. Sources can be refreshed, edited, switched off and removed there, and there's a JSON box if you'd rather paste a config. A source file can now list `"include"` to keep only some channels of a playlist.
- **Commercials and bumpers from playlists.** A plugin can name YAML lists for its commercials and for its bumpers (`"commercials": [...]`, `"bumpers": [...]`), YouTube or archive.org, and a break plays bumper, commercials, bumper between episodes. `COMMERCIALS_YAML` and `BUMPERS_YAML` do the same for every channel with commercial breaks on. Your own clips folder still works and is the fallback (#13).
- **archive.org in plugin lists.** A line in a plugin's YAML can now be an Internet Archive item, collection or search, not only YouTube. Every MP4 in it becomes an episode, so you can build a channel from your own uploads. Works for plugins you install or write yourself and for `import-plugins.js` on a self-hosted API.
- The channel packs list their Internet Archive shows as real sources now (Kids WB was empty without them). Unsolved Mysteries gets two Archive sets for episodes YouTube hides behind an age check.
- **Toonami** channel pack in the Plugin Store: full broadcast blocks with the bumpers and commercials. Now with the Toonami Rising Sun playlist as a second source of blocks.
- **Pick a channel's guide by hand.** Each IPTV source has a Channels list in Settings showing the guide channel every channel found and how. Search the guide and pick another, switch a channel's guide off, or leave it on automatic.
- **Several guides per IPTV source.** `"epg"` can be a list of up to five. The first guide that has a channel wins and the rest fill the gaps.
- **Stream profiles for IPTV.** Three built in: FFmpeg (the default), Proxy (hands MPEG-TS straight to your media server with no FFmpeg) and Transcode (always converts). Add your own with a User-Agent, Referer and other headers, picture size, bitrates, deinterlacing, a shorter or longer look at the stream, and a timeout. Set one per source or per channel.
- More playlist dialects are read: single quoted and unquoted attributes, `#EXTHTTP`, `#KODIPROP` stream headers, `user-agent="…"` attributes, Kodi style `|User-Agent=…` on the address and `http-cookie`. The wiki says how to add Xtream Codes providers and an HDHomeRun.
- The dashboard shows what's on an IPTV channel now, from its guide, not just the channel's name.
- **Music video channels.** A plugin can set `"category": "Music Videos"` (or Commercials, Bumpers, Theme Songs, Trailers) in its config so short videos aren't filtered out as clips. The log now tells you when a channel is being emptied for that reason (#9).

### Changed
- Self-hosted API: `import-live.js` switches off a live channel when its line is taken out of `live-channels.yaml`. Before, the channel stayed on the air until you removed it from the database by hand.
- The lineup, the M3U and the guide now share one rule for which channels are on the air, so they can't disagree.
- Working out what's playing no longer looks up a module on every request. On a slow or network disk that was most of the cost of a dashboard refresh.
- Two plugins asking for the same channel number: the one whose file name comes first wins, on every system.

### Fixed
- **IPTV guides didn't map.** Channels only matched a guide by `tvg-id`, so playlists that leave `tvg-id` empty and key their guide by channel name (a lot of providers) got no programmes at all. Channels now also match by name, and by name without the country tag and "HD".
- **Big IPTV guides weren't read.** Anything over 60 MB gzipped was refused, and the whole file was unpacked into memory. Guides are read as a stream now, so a national guide (60 MB packed, half a gigabyte unpacked) takes a few seconds and little memory. A guide that can't be read is shown on its source in Settings instead of only in the log.
- **No sound on IPTV channels in the dashboard player.** When a channel's AAC sound was passed through, the MP4 the browser got had no decoder settings for it, so the picture played silent. Sound a quick look at the stream missed is no longer dropped either.
- A viewer leaving an IPTV channel no longer fills the log with FFmpeg's "Broken pipe" and "Immediate exit requested".
- The IPTV source list showed the path of the playlist address, which for some providers is the login. It shows the host only.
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
