# SurfArr Player for Windows

A TV player for your SurfArr server. It finds the server on your network the way Plex and Jellyfin do (the HDHomeRun discovery protocol), shows its channels with what's on now and next, and plays them. It works with a real HDHomeRun too.

Written in Rust with [Tauri](https://tauri.app). Needs SurfArr 2.1.18 or newer for the guide to line up with what plays.

## Using it

Install it, start it, and it looks for your server. If it doesn't find one, type the address you open the SurfArr dashboard at, like `192.168.1.50:8888`. A real HDHomeRun is on port 80: `192.168.1.20:80`.

| Key | Does |
|---|---|
| Up / Down, Page Up / Page Down | Channel up / down |
| 0 to 9 | Type a channel number |
| Enter | Channel list (Enter again tunes the picked one) |
| F, F11, double click | Full screen |
| M, + and - | Mute, volume |
| Esc | Close the list, leave full screen |

It remembers your server, your last channel and the volume.

### No server?

Click **Watch without a server** on the first screen. The player then plays the SurfArr channels straight from the internet, the same ones as [surfarr.tv/watch](https://surfarr.tv/watch.html): nothing to install or set up. Up / Down change channel, number keys tune, Enter opens the channel list, F11 is full screen. Move the mouse or tap the picture for **Use my server** to switch back. The player remembers which one you picked.

## How it's put together

| Folder | What |
|---|---|
| `core/` | Rust, standard library only. Finds tuners (`hdhr`), reads an address someone typed (`addr`), and relays the tuner to the window (`relay`). |
| `src-tauri/` | The Tauri app: the window, and four commands that hand `core` to the interface. |
| `ui/` | The interface: plain HTML, CSS and JavaScript, no build step. `lib/guide.js` is the logic (lineup, guide, now and next). |
| `scripts/` | `vendor.js` copies the stream library into `ui/vendor`; `sign.ps1` signs one file. |
| `test/` | Tests for the interface's logic. |

The window is a web view, and a web view may only read a stream from another machine if that machine allows it. So the window talks to a small relay on `127.0.0.1` instead, and the relay fetches from the tuner. The relay only forwards to the tuner you connected to, and only for requests that carry a token made when the app started.

## Building it yourself

You need [Rust](https://rustup.rs), Node 22 and, on Windows, the WebView2 runtime (Windows 10 and 11 have it).

```
cd player
npm install
npm run dev      # run it
npm run build    # make the installer: src-tauri/target/release/bundle/nsis/
```

Tests:

```
cd player/core && cargo test
cd player && npm test
```

## Releases and signing

`.github/workflows/player.yml` tests, builds and signs. Push a tag like `player-v1.0.0` (the same version as in `package.json`, `src-tauri/tauri.conf.json` and the two `Cargo.toml` files) and the installer is attached to a release.

Signing is switched on by adding secrets and variables to the repository (Settings → Secrets and variables → Actions). The workflow file lists them. With Azure Artifact Signing: the secrets `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` and `AZURE_TENANT_ID`, and the variables `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE` and, to check the name on the certificate, `AZURE_SIGNING_PUBLISHER`. Without any, the installer is built unsigned.

Pull requests sign with a throwaway certificate that nobody trusts, only to prove the signing steps still work.

When Azure signing is set up, every run first signs a small throwaway file with it (the step "Check that Azure signing works"), before the long build and on pull requests too. If that step fails, its log has everything SignTool said and what it usually means. The usual ones:

- **403 Forbidden**: the app registration is missing the role `Artifact Signing Certificate Profile Signer` (older accounts call it `Trusted Signing Certificate Profile Signer`) on the signing account, or `AZURE_SIGNING_ENDPOINT` is not the account's region, or the account or profile name is not spelled as in the portal.
- **AADSTS7000215, invalid_client**: `AZURE_CLIENT_SECRET` is not the secret's Value, or it has run out.
- **AADSTS700016, AADSTS90002**: `AZURE_CLIENT_ID` or `AZURE_TENANT_ID` is wrong.
