# SurfArr Player for Android

A native Android app that watches SurfArr like a TV: phones, tablets and Android TV (Google TV, Fire TV, Shield). It finds your SurfArr server on the network, lists its channels with what is on now and next, and plays them with ExoPlayer (Media3).

It also works with a real HDHomeRun tuner, as long as the tuner sends H.264.

## Using it

| | Phone or tablet | TV remote |
| --- | --- | --- |
| Next / previous channel | swipe up / down, or the CH buttons | up / down, CH+ / CH− |
| Channel list | double tap, swipe right, or Channels | OK, left, Guide or Menu |
| Go to a channel by number | type it on a keyboard | the number keys |
| What is on | tap | Info, or any key |
| Back | Back closes the list first, then leaves | |

The server and the channel you were on are remembered. **Server** in the channel list goes back to choosing a server.

### No server?

Tap **Watch without a server** on the first screen. The app then plays the SurfArr channels straight from the internet, the same ones as [surfarr.tv/watch](https://surfarr.tv/watch.html), so there's nothing to set up. Surf the same way: up / down or CH+ / CH− change channel, OK or Guide opens the channel list, number keys tune, Info shows what's on. On a phone, tap the picture for CH −, Channels, CH + and Mute. Back on that screen offers **Use my server** to go back to a server. The app remembers which one you picked.

On a SurfArr server the app asks for the stream with its clock kept running across the joins between videos (`/stream/<id>?timeline=continuous`, SurfArr 2.1.19 and newer), so one video follows the next without a stall. Older servers still play, but may pause at each new video until the app tunes again.

## Building

Android Studio (Koala or newer) opens this folder as it is. From a terminal:

```
./gradlew testDebugUnitTest   # the tests (address parsing, tuner discovery, the guide)
./gradlew assembleRelease     # app/build/outputs/apk/release/
```

A release build is signed with your key when these are set, else with the debug key:

```
ANDROID_KEYSTORE_FILE=/path/to/surfarr-release.jks
ANDROID_KEYSTORE_PASSWORD=…
ANDROID_KEY_ALIAS=surfarr
ANDROID_KEY_PASSWORD=…   # only if the key has its own password
```

| Folder | What is there |
| --- | --- |
| `app/src/main/java/tv/surfarr/player/` | `MainActivity.kt` the screen; `Hdhr.kt` finding tuners (HDHomeRun discovery, UDP 65001); `Guide.kt` lineup, guide and channel logic; `Addr.kt` reading a typed address |
| `app/src/test/` | Unit tests, including SurfArr's own discovery reply byte for byte |
| `app/src/main/res/` | Layouts, colours, icons and the Android TV banner |

## Releases and signing

`.github/workflows/android.yml` tests and builds on every pull request. Push a tag like `android-v1.0.0` (the same as `versionName` in `app/build.gradle.kts`) and the APK and the Play Store bundle are attached to a release. The workflow file lists the signing secrets and how to make a keystore.
