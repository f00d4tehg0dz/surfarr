# Commercials

SurfArr can play commercial breaks between episodes, like a real station break. The commercials can come from YouTube or Internet Archive playlists, from a folder of your own clips, or both. A channel can also have **bumpers**: short channel idents that play before and after the commercials.

A break looks like this:

```
episode → bumper → commercials (about 2½ minutes) → bumper → next episode
```

## Commercials and bumpers from playlists

Break lists use the same format as a plugin's playlist file, one source per line (`Year - Name - URL`). YouTube playlists, channels and single videos work, and so do archive.org items, collections and searches.

`commercials.yaml`

```
2000 - Toys commercials - https://www.youtube.com/playlist?list=PLxxxxxxxxx
1996 - Soda ads - https://archive.org/details/some-commercial-collection
```

`mtv-ident.yaml`

```
2000 - MTV Ident - https://www.youtube.com/playlist?list=PLxxxxxxxxx
```

### For one channel

Put the lists next to the plugin's files in your `plugins/` folder and name them in the plugin's `.json`:

```json
{
  "name": "MTV Italia",
  "channelNumber": 611,
  "yamlFile": "mtv.yaml",
  "category": "Music Videos",
  "commercials": ["commercials.yaml", "another.yml"],
  "bumpers": ["mtv-ident.yaml"],
  "enabled": true,
  "settings": { "shuffle": true }
}
```

- `commercials` and `bumpers` each take one file name or a list of them. You can use just one of the two.
- Naming lists turns breaks on for that channel. The **Commercial breaks** switch on the channel in the dashboard turns them off again. To add lists without switching breaks on, put `"includeCommercials": false` under `settings`.
- Run a sync (*Settings → Sync Now*) after changing the lists.

This block form does the same thing, if you prefer it:

```json
"breaks": [
  { "type": "bumpers", "yamlFiles": ["mtv-ident.yaml"] },
  { "type": "commercials", "yamlFiles": ["commercials.yaml"] }
]
```

### For every channel

Put the lists in your `plugins/` folder and set:

```
COMMERCIALS_YAML=commercials.yaml
BUMPERS_YAML=idents.yaml
```

Both take several file names separated by commas. These lists are used by every channel that has **Commercial breaks** turned on in the dashboard and no lists of its own.

### How breaks are put together

- Commercials are picked at random until the break is about `COMMERCIAL_BREAK_SECONDS` long (default 150), 8 clips at most. A clip is never repeated inside one break.
- One bumper opens the break and another closes it. With a single bumper in the list, it plays on both sides. With bumpers and no commercials, one bumper plays between episodes.
- Anything longer than about 5 minutes is skipped as a commercial, and anything over 2 minutes as a bumper, so a "one hour of 90s commercials" compilation in a playlist doesn't turn into a one hour break.
- A clip that has been deleted or made private is skipped and not picked again. A break never stops the channel.
- Lists are read again on every sync. If a playlist can't be reached, the clips from last time stay.
- The lists are filtered like a `Commercials` or `Bumpers` channel: short clips are fine, reaction and review videos are dropped.

## Commercials from a folder

1. Put video files (`.mp4`, `.mkv`, `.avi`, `.ts`, `.mov` or `.wmv`) in a folder.
2. Make the folder available to SurfArr.
   - **Docker:** the image already looks in `/app/server/data/commercials`, so just mount your folder there:

     ```yaml
     volumes:
       - retroarr-db:/app/server/db
       - /path/to/your/commercials:/app/server/data/commercials:ro
     ```

   - **Manual install:** put the clips in `server/data/commercials`, or set `COMMERCIALS_DIR` to your folder.

3. In the dashboard, open a channel and turn on **Commercial breaks**.

SurfArr checks the folder for new or removed clips every 5 minutes, with no restart needed. If a channel has commercial lists, those are used and the folder is the fallback. Bumpers from a list still play around clips from the folder.

## Good to know

- Breaks only play through the tuner and M3U streams (Plex, Jellyfin, Emby, IPTV players), not in the browser player.
- Breaks play before an episode starts. Tuning in halfway through an episode goes straight to the episode.
- The guide lists episodes, not breaks, so after a break the stream runs a little behind the guide until you change channel.
- Live and IPTV channels never get breaks.

Want commercials as a channel of their own instead? Tune to **106 80s/90s Commercials**, **100 Infomercials** or **44 90s Commercials**.
