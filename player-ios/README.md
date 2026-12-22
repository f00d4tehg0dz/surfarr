# SurfArr Player for iPhone and iPad

A native SwiftUI app that watches SurfArr like a TV. It finds your SurfArr server on the home network, lists the channels with what is on now and next, and plays them with AVPlayer, AirPlay included.

iOS can't play the MPEG-TS a tuner sends, so the app plays SurfArr's channels as HLS (`/hls/<channel>.m3u8`, SurfArr 2.1.19 and newer). A real HDHomeRun's channels don't play on iPhone.

## Using it

- Swipe up or down on the picture for the next or previous channel
- Double tap, swipe right, or the list button for every channel, with search
- Tap to show or hide what is on
- On an iPad with a keyboard, the number button takes a channel number
- The AirPlay button sends the channel to an Apple TV

The server and the channel are remembered. **Server** in the channel list goes back to choosing one.

**Finding the server.** iOS only lets an app send the HDHomeRun discovery broadcast with a permission Apple has to grant, so the app asks every address on your Wi-Fi network for `/discover.json` instead, on port 8888 (SurfArr) and then 80 (an HDHomeRun). iOS asks once whether the app may use the local network: it needs a yes. If the server is on another network, type its address.

### No server?

Tap **Watch without a server** on the first screen. The app then plays the SurfArr channels straight from the internet, the same ones as [surfarr.tv/watch](https://surfarr.tv/watch.html). Tap the picture for CH −, Channels, CH + and Mute; on an iPad keyboard the arrows change channel and the number keys tune. **Use my server** in the corner goes back to a server. The app remembers which one you picked.

## Building

You need a Mac with Xcode 16 and [XcodeGen](https://github.com/yonaskolb/XcodeGen), which makes the Xcode project from `project.yml`:

```
brew install xcodegen
cd player-ios
xcodegen generate
open SurfArrPlayer.xcodeproj
```

To run it on your own phone, put your team id in `Signing.xcconfig` (and a bundle id of your own if `tv.surfarr.player` is taken).

The logic is a Swift package with its own tests, which run on any Mac:

```
cd player-ios/SurfArrCore
swift test
```

| Folder | What is there |
| --- | --- |
| `SurfArrPlayer/` | The app: `PlayerModel.swift` (finding, tuning, the player), `ContentView.swift` (the screen), `LocalNetwork.swift` (the network scan) |
| `SurfArrCore/` | Address parsing, the lineup and guide, now and next, the scan's address list. Tested |
| `project.yml`, `Signing.xcconfig` | The Xcode project, and who signs it |

## Releases and signing

`.github/workflows/ios.yml` tests the logic and builds the app on every pull request. Push a tag like `ios-v1.0.0` (the same as `MARKETING_VERSION` in `project.yml`) and the `.ipa` is attached to a release. The workflow file lists the signing secrets and how to make them. Without them the `.ipa` is unsigned, for a sideloading tool to sign.
