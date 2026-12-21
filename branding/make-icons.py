#!/usr/bin/env python3
"""Makes every app icon from the SurfArr logo.

    python3 branding/make-icons.py        (Pillow, numpy and scipy)

Source: branding/logo-square-512.png, the logo on its blue rays, square and
full-bleed. A bigger square source (1024) can replace it and everything gets
sharper. The TV is cut out of the rays, and the rays are drawn again at each
size, so the pieces can be put together however each platform wants them:

    Windows   player/src-tauri/icons/       32x32, 128x128, 128x128@2x, icon.png, icon.ico,
              player/ui/logo.png            and the logo on the first screen
    Android   player-android/.../res/       mipmaps (old launchers), the adaptive icon's
                                            two layers, the Android TV banner, the in-app logo
    iOS       player-ios/.../Assets.xcassets AppIcon (1024, no transparency), Logo
"""
import math
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'branding', 'logo-square-512.png')

LIGHT = (65, 105, 255)
DARK = (47, 91, 255)
NAVY = (30, 39, 68)
CREAM = (255, 246, 230)
PINK = (255, 79, 147)
YELLOW = (255, 203, 61)


def cut_out_tv():
    """The TV and its antennas, on transparency."""
    src = np.asarray(Image.open(SRC).convert('RGB')).astype(float)
    blues = np.array([LIGHT, DARK], float)
    d = np.min(np.linalg.norm(src[:, :, None, :] - blues[None, None, :, :], axis=3), axis=2)
    lab, n = ndimage.label(d > 40)
    sizes = ndimage.sum(d > 40, lab, range(1, n + 1))
    shape = ndimage.binary_fill_holes(lab == (np.argmax(sizes) + 1))
    near = ndimage.binary_dilation(shape, iterations=2)
    alpha = np.where(shape, 1.0, np.where(near, np.clip((d - 8) / 40, 0, 1), 0))
    rgb = src.copy()
    rgb[(alpha > 0) & (alpha < 1)] = NAVY  # no blue fringe round the outline
    tv = Image.fromarray(np.dstack([rgb, alpha * 255]).astype(np.uint8), 'RGBA')
    box = tv.getbbox()
    # Where the TV sits in the square logo, as fractions, to put it back the same
    placement = ((box[0] + box[2]) / 2 / src.shape[1], (box[1] + box[3]) / 2 / src.shape[0], (box[3] - box[1]) / src.shape[0])
    return tv.crop(box), placement


TV, PLACE = cut_out_tv()


def rays(w, h=None):
    """The blue rays, drawn at any size (sharper than scaling the source)."""
    h = h or w
    s = 4  # drawn big, then scaled down, for smooth edges
    im = Image.new('RGB', (w * s, h * s), LIGHT)
    d = ImageDraw.Draw(im)
    cx, cy, r = w * s / 2, h * s / 2, math.hypot(w, h) * s
    for i in range(16):
        a0 = math.radians(-4 + i * 22.5)
        a1 = a0 + math.radians(11.25)
        d.polygon([(cx, cy), (cx + r * math.cos(a0), cy + r * math.sin(a0)), (cx + r * math.cos(a1), cy + r * math.sin(a1))], fill=DARK)
    return im.resize((w, h), Image.LANCZOS)


def tv_at(height):
    return TV.resize((round(TV.width * height / TV.height), round(height)), Image.LANCZOS)


def square(size):
    """The logo as the source has it: rays to the edges, the TV in the middle."""
    im = rays(size).convert('RGBA')
    tv = tv_at(size * PLACE[2])
    im.alpha_composite(tv, (round(size * PLACE[0] - tv.width / 2), round(size * PLACE[1] - tv.height / 2)))
    return im


def rounded(size, radius=0.18):
    """The logo with rounded corners, for places that show it as it is."""
    im = square(size)
    s = 4
    mask = Image.new('L', (size * s, size * s), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size * s - 1, size * s - 1], radius=size * s * radius, fill=255)
    im.putalpha(mask.resize((size, size), Image.LANCZOS))
    return im


def tv_only(size, fill=0.9):
    """Just the TV, on transparency, for the smallest sizes where rays are noise."""
    im = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    tv = tv_at(size * fill)
    im.alpha_composite(tv, ((size - tv.width) // 2, (size - tv.height) // 2))
    return im


def save(im, *parts):
    path = os.path.join(ROOT, *parts)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    im.save(path)
    return path


def windows():
    icons = ('player', 'src-tauri', 'icons')
    favicon = Image.open(os.path.join(ROOT, 'branding', 'favicon.ico'))
    save(favicon.ico.getimage((32, 32)).convert('RGBA') if (32, 32) in favicon.ico.sizes() else tv_only(32), *icons, '32x32.png')
    save(rounded(128), *icons, '128x128.png')
    save(rounded(256), *icons, '128x128@2x.png')
    save(rounded(512), *icons, 'icon.png')
    # The logo in the window's own screens
    save(rounded(256), 'player', 'ui', 'logo.png')
    # Small sizes come from the site's favicon, which is drawn for them; from
    # 64 up, the full logo
    favicon = Image.open(os.path.join(ROOT, 'branding', 'favicon.ico'))
    small = {}
    for n in sorted(favicon.ico.sizes()):
        small[n[0]] = favicon.ico.getimage(n).convert('RGBA')
    small.setdefault(24, small[max(small)].resize((24, 24), Image.LANCZOS))
    frames = [small.get(n) or tv_only(n) for n in (16, 24, 32, 48)] + [rounded(n) for n in (64, 128, 256)]
    frames[-1].save(os.path.join(ROOT, *icons, 'icon.ico'), format='ICO', sizes=[f.size for f in frames], append_images=frames[:-1])


def android():
    res = ('player-android', 'app', 'src', 'main', 'res')
    for density, scale in (('mdpi', 1), ('hdpi', 1.5), ('xhdpi', 2), ('xxhdpi', 3), ('xxxhdpi', 4)):
        # Launchers before Android 8 show this as it is
        save(rounded(round(48 * scale), radius=0.2), *res, f'mipmap-{density}', 'ic_launcher.png')
        # Android 8 and newer: two 108 dp layers the launcher masks to its own shape.
        # The TV stays inside the 66 dp circle every mask keeps
        layer = round(108 * scale)
        save(rays(layer), *res, f'mipmap-{density}', 'ic_launcher_background.png')
        fg = Image.new('RGBA', (layer, layer), (0, 0, 0, 0))
        tv = tv_at(layer * 48 / 108)
        fg.alpha_composite(tv, ((layer - tv.width) // 2, (layer - tv.height) // 2))
        save(fg, *res, f'mipmap-{density}', 'ic_launcher_foreground.png')
    adaptive = '''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
'''
    path = os.path.join(ROOT, *res, 'mipmap-anydpi-v26', 'ic_launcher.xml')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w') as f:
        f.write(adaptive)
    # The logo in the app's own screens
    save(rounded(256), *res, 'drawable-nodpi', 'logo.png')
    # Android TV's home screen banner: 320 x 180 at xhdpi
    banner = rays(640, 360).convert('RGBA')
    tv = tv_at(230)
    banner.alpha_composite(tv, (36, (360 - tv.height) // 2))
    d = ImageDraw.Draw(banner)
    left = 36 + tv.width + 24
    room = 640 - left - 36
    font = os.path.join('/usr/share/fonts/truetype/google-fonts/ofl/montserrat', 'Montserrat[wght].ttf')
    size = 96
    while True:
        try:
            f = ImageFont.truetype(font, size)
            f.set_variation_by_name('Black')
        except OSError:
            f = ImageFont.load_default()
            break
        if d.textlength('SurfArr', font=f) + 10 <= room or size <= 40:
            break
        size -= 2
    x, y = left, 180
    surf = 'Surf'
    for word, colour in ((surf, CREAM), ('Arr', PINK)):
        d.text((x + 5, y + 6), word, font=f, fill=NAVY, anchor='lm')  # shadow
        d.text((x, y), word, font=f, fill=colour, anchor='lm', stroke_width=5, stroke_fill=NAVY)
        x += d.textlength(word, font=f)
    save(banner.resize((320, 180), Image.LANCZOS), *res, 'drawable-xhdpi', 'banner.png')


def ios():
    assets = ('player-ios', 'SurfArrPlayer', 'Assets.xcassets')
    # The App Store wants 1024 square with no transparency; iOS rounds the corners
    save(square(1024).convert('RGB'), *assets, 'AppIcon.appiconset', 'icon-1024.png')
    save(rounded(228), *assets, 'Logo.imageset', 'logo.png')


if __name__ == '__main__':
    windows()
    android()
    ios()
    print('Made the icons from', os.path.relpath(SRC, ROOT))
