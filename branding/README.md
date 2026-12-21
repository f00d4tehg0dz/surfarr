# SurfArr logo and app icons

| File | What it is |
| --- | --- |
| `logo-square-512.png` | The logo on its blue rays, square, edge to edge. Every app icon is made from it |
| `logo-rounded-256.png` | The same with rounded corners and transparent outside them |
| `favicon.ico` | 16, 32 and 48 px, drawn for small sizes. Windows uses these frames |

`python3 branding/make-icons.py` makes every app icon from them (needs Pillow, numpy and scipy):

- Windows: `player/src-tauri/icons/` and the logo on the player's first screen (`player/ui/logo.png`)
- Android: the launcher icon for old and new launchers (an adaptive icon: the rays as the background, the TV in front, so each launcher's mask shape works), the Android TV banner, the logo on the app's first screen
- iPhone and iPad: the App Store icon (1024, no transparency) and the logo on the first screen

The TV is cut out of the rays and the rays are drawn again at each size, so a new square logo dropped in as `logo-square-512.png` (a 1024 one is sharper still) is all it takes to change them all.
