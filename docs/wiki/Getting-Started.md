# Getting started

SurfArr is retro cable TV: channels that are always on, sorted by decade and genre. Tune in and something is already playing, the same for everyone. It's free, there's no account, and nothing to sign up for.

There are three ways to use it. Pick the one that fits.

| | You need | Takes |
|---|---|---|
| **[1. Just watch](#1-just-watch)** in your browser | Nothing | A click |
| **[2. Run your own SurfArr](#2-run-your-own-surfarr)** for Plex, Jellyfin, Emby, an IPTV app or the SurfArr Player apps | A computer or NAS that stays on, with Docker | About 10 minutes |
| **[3. Make it yours](#3-make-it-yours)**: your own channels, add-on packs, your own API | Your own SurfArr (way 2) | As long as you like |

---

## 1. Just watch

Open **[surfarr.tv/watch](https://surfarr.tv/watch.html)**, pick a channel from the guide, and it starts wherever that channel is right now. When an episode ends the next one starts on its own. There's a chat room on the side.

![The watch page on surfarr.tv](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/watch-online.jpg)

Rather have an app? The SurfArr Player apps for Windows, Android, Android TV, iPhone and iPad (from [Releases](https://github.com/f00d4tehg0dz/surfarr/releases)) do the same: pick **Watch without a server** on the first screen and surf with the remote, the arrow keys or a tap.

That's it. If you'd like the channels in Plex or Jellyfin, or want to make your own, carry on to way 2.

---

## 2. Run your own SurfArr

Your own SurfArr is one small program (a Docker container) that runs on a computer or NAS at home. Your TV apps then see it as a TV tuner, like an antenna box, with a full TV guide.

It gets its channels from the free SurfArr API, already set up. You don't need to run anything else, find any videos or make any lists.

### Step 1: get Docker

Docker runs SurfArr. Install it once:

| On | Get |
|---|---|
| Windows or Mac | [Docker Desktop](https://www.docker.com/products/docker-desktop/) |
| Linux | `curl -fsSL https://get.docker.com \| sh` |
| Synology | **Container Manager** from the Package Center |
| Unraid | The **Docker Compose Manager** plugin, then the file below |
| Raspberry Pi 4 or 5 | The Linux line above |

### Step 2: start SurfArr

Make a folder called `surfarr`, and in it a file called `docker-compose.yml` with this in it:

```yaml
services:
  surfarr:
    image: f00d4tehg0dz/surfarr:latest
    container_name: surfarr
    restart: unless-stopped
    network_mode: host            # lets Plex and Jellyfin find the tuner on their own
    volumes:
      - retroarr-db:/app/server/db
    environment:
      - TZ=America/New_York       # your time zone, so the guide shows your times

volumes:
  retroarr-db:
```

> **On Windows or Mac (Docker Desktop)**, swap the `network_mode: host` line for these two lines. You'll type the tuner's address into Plex yourself in step 4 instead of it being found:
> ```yaml
>     ports:
>       - "8888:8888"
> ```

Then, in that folder:

```bash
docker compose up -d
```

### Step 3: open the dashboard

Go to **`http://<your-computer's-address>:8888`** in a browser. Give it a minute the first time while it fetches the channels.

Not sure of your computer's address? On Windows run `ipconfig` and look for **IPv4 Address**. On a Mac it's in **System Settings → Network**. On Linux run `hostname -I`. It looks like `192.168.1.50`. On the computer running SurfArr itself, `http://localhost:8888` works too.

![The dashboard's home page: what's on now, and the addresses for your TV apps](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-on-now.jpg)

The home page shows what's on every channel right now. Click **Tune in** to watch in the browser, or open **TV Mode** for a full-screen TV you surf with the arrow keys:

![TV Mode](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-tv-mode.jpg)

### Step 4: watch it on your TV

The **Hook up your TV app** box on the home page has the three addresses you need. Click one to copy it.

![The tuner, M3U and guide addresses, with copy buttons](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-tuner-addresses.jpg)

| Watching in | Do this |
|---|---|
| **Plex** | **Settings → Live TV & DVR → Set up Plex DVR**. SurfArr shows up as a tuner; pick it. For the guide choose **XMLTV** and paste the **Guide** address. Not listed? Click **Don't see your device?** and paste the **Tuner** address |
| **Jellyfin** | **Dashboard → Live TV → Add Tuner Device**, choose **HD Homerun**, paste the **Tuner** address. Then under **TV Guide Data Providers** add **XMLTV** with the **Guide** address |
| **Emby** | **Settings → Live TV → Add Tuner**, choose **HD Homerun**, paste the **Tuner** address. Then add an **XMLTV** guide with the **Guide** address |
| **An IPTV app** (VLC, TiviMate, IPTV Smarters) | Add a playlist with the **M3U** address, and an EPG with the **Guide** address |
| **SurfArr Player** for Windows, Android, Android TV, iPhone and iPad | Download it from [Releases](https://github.com/f00d4tehg0dz/surfarr/releases). It finds your SurfArr on its own |

More detail for each: [Connecting Media Servers](Connecting-Media-Servers).

### Keeping it up to date

```bash
docker compose pull && docker compose up -d
```

Your settings and channels are kept. The channel lineup updates itself every night.

---

## 3. Make it yours

All of these are in the dashboard; there's no file to edit.

**Add-on channel packs.** **Plugins** has community channel packs: Fox Kids, Nick at Nite, MTV Classics, Saturday Morning Cartoons and more. Click **Install** and the channel is on. See [Plugins](Plugins).

![The plugin store](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-plugins.jpg)

**Your own channels.** **Settings → My channels**: give it a name, paste YouTube playlist, channel or video links, or archive.org links, one per line, and save. It plays around the clock like every other channel, with commercial breaks if you want them. See [Dashboard](Dashboard#settings).

![Making a channel from your own links](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-my-channels.jpg)

**Every channel's settings.** Click a channel to see everything in its rotation, shuffle it or play it in order, switch commercial breaks on, or turn it off.

![A channel's page](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-channel.jpg)

**IPTV.** Already have an IPTV playlist? **Settings → IPTV** adds its channels next to SurfArr's, with their guide. See [IPTV](IPTV).

**Your own API.** The lineup comes from the free SurfArr API (`https://retroarr-api.f00d.me`). You can run the same API yourself, with your own lists, and use it instead of the public one or as well as it: **Settings → Channel sources**, one address per line. See [Self-Hosting the API](Self-Hosting-the-API).

![Settings: where the lineup comes from](https://raw.githubusercontent.com/f00d4tehg0dz/surfarr/main/docs/images/dashboard-settings.jpg)

---

## Questions people ask

**Does it cost anything, or need an account?** No and no.

**Can I record, pause or skip?** No. It's TV: it's on, and you tune in. Plex and Jellyfin can record from the tuner like any channel if you set that up there.

**Does my computer need to stay on?** Yes, while you watch. SurfArr does very little until something is tuned in.

**How many TVs can watch at once?** Four channels at a time out of the box; change **Tuner Count** in Settings.

**Something doesn't play?** See [Troubleshooting](Troubleshooting), or tell us on the dashboard's **Report** page.
