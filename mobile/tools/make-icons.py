# Makes the Android and iOS app icons and splash screens from HYDRA's logo (2026-12-28) in tools/logo/.
# Run from mobile/: python3 tools/make-icons.py   (needs Pillow and cairosvg: pip install pillow cairosvg).
# The results are committed, so CI does not need this. The logo files are used as given, never redrawn.
import glob, io, os
import cairosvg
from PIL import Image, ImageDraw
LOGO = os.path.join('tools', 'logo')
BG = (0x1B, 0x26, 0x33)  # logo background #1B2633
def render(name, w, h=None):
    return Image.open(io.BytesIO(cairosvg.svg2png(url=os.path.join(LOGO, name), output_width=w, output_height=h or w))).convert('RGBA')
def app(px):  # rounded app tile: the logo's own small-size PNGs where given, small variant up to 50 px, full above
    given = os.path.join(LOGO, f'HYDRA_icon_{px}.png')
    if os.path.exists(given): return Image.open(given).convert('RGBA')
    return render('HYDRA_app_icon_small.svg' if px <= 50 else 'HYDRA_app_icon.svg', px)
def flat(px):  # opaque full-bleed square for iOS (iOS rounds the corners itself)
    s = Image.new('RGBA', (px, px), BG + (255,)); s.alpha_composite(app(px)); return s.convert('RGB')
def round_(px):  # circle of the maskable (full-bleed) icon
    n = px * 4; src = render('HYDRA_app_icon_maskable.svg', n); m = Image.new('L', (n, n), 0); ImageDraw.Draw(m).ellipse((0, 0, n - 1, n - 1), fill=255)
    out = Image.new('RGBA', (n, n), (0, 0, 0, 0)); out.paste(src, (0, 0), m); return out.resize((px, px), Image.LANCZOS)
def foreground(px):  # adaptive icon layer (108 dp): symbol only, placed as in the maskable icon (72 dp visible area = maskable canvas)
    n = round(px * (72 / 108) * 0.86 * 390 / 512); out = Image.new('RGBA', (px, px), (0, 0, 0, 0))
    out.alpha_composite(render('HYDRA_symbol_on_dark.svg', n), ((px - n) // 2, (px - n) // 2)); return out
def splash(w, h, frac):  # centred symbol on the logo background
    s = Image.new('RGBA', (w, h), BG + (255,)); n = int(min(w, h) * frac)
    s.alpha_composite(render('HYDRA_symbol_on_dark.svg', n), ((w - n) // 2, (h - n) // 2)); return s.convert('RGB')
def save(img, path): img.save(path, optimize=True)
res = 'android/app/src/main/res'
for d, px in {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}.items():
    save(app(px), f'{res}/mipmap-{d}/ic_launcher.png')
    save(round_(px), f'{res}/mipmap-{d}/ic_launcher_round.png')
    save(foreground(round(px * 108 / 48)), f'{res}/mipmap-{d}/ic_launcher_foreground.png')
with open(f'{res}/values/ic_launcher_background.xml', 'w') as f:
    f.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#1B2633</color>\n</resources>\n')
for p in glob.glob(f'{res}/drawable*/splash.png'):
    w, h = Image.open(p).size; save(splash(w, h, 0.3), p)
save(flat(1024), 'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png')
# the launch screen fills the screen with this square (aspect fill), so the symbol is kept smaller than on Android
for p in glob.glob('ios/App/App/Assets.xcassets/Splash.imageset/*.png'): save(splash(2732, 2732, 0.2), p)
print('icons and splash screens written')
