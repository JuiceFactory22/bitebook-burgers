#!/usr/bin/env python3
"""Rebuild lib/spin-photos.js and img/spin/ from the photo sheet's Main photos.

Run from the repo root:  python3 scripts/regen-spin-photos.py mains.json
Needs Pillow (pip install --break-system-packages pillow).

mains.json is a list, in Events-tab order, of
  {"name": "<Events col B>", "city": "denver|nashville|phoenix", "pid": "P0123", "drive_id": "<Drive file ID of that photo>"}
built from the "BiteBook Restaurant Photos" sheet (Events tab col F = Main photo; the Drive file is named "<pid>-...").

- A restaurant whose Main photo is one of the PLACEHOLDERS (and isn't that photo's own restaurant) points at a
  shared file in img/spin/placeholders/ and gets a third value `true` in SPIN_PHOTOS.
- Images that look the same as the current file are left untouched, so the diff only shows real changes.
- Images no longer used are deleted.
Prints "NO CHANGES" when nothing changed.
"""
import io, json, os, re, subprocess, sys, urllib.request
from PIL import Image, ImageChops, ImageOps, ImageStat

PLACEHOLDERS = {
    'P0010': 'Ingas Alpine Tavern',
    'P0034': "Swanky's Vittles and Libations",
    'P0568': "McCreary's Irish Pub & Eatery",
    'P0868': '414 Pub Pizza & Karaoke - Mesa',
    'P0866': 'Blu Burger Grille',
    'P0005': "Beau Jo's (Denver / Arvada / Lone Tree)",
    'P0033': "Rome's Saloon",
    'P0022': 'Peckish Pizza and Wings',
    'P0803': 'Bonfire Craft Kitchen & Tap House',
    'P0017': "Mama Jo's Chicken, Biscuits, BBQ",
}
CITIES = ['denver', 'nashville', 'phoenix']
MAX_SIDE, QUALITY = 900, 82


def slug(n):
    n = n.lower().replace("'", '').replace('’', '')
    return re.sub(r'-+', '-', re.sub(r'[^a-z0-9]+', '-', n)).strip('-')


def fetch(drive_id):
    with urllib.request.urlopen(f'https://lh3.googleusercontent.com/d/{drive_id}=w2000') as r:
        return Image.open(io.BytesIO(r.read()))


def looks_same(a, b):
    a = a.convert('L').resize((32, 32)); b = b.convert('L').resize((32, 32))
    return ImageStat.Stat(ImageChops.difference(a, b)).mean[0] < 6


def write(img, dest):
    img = ImageOps.exif_transpose(img).convert('RGB')
    img.thumbnail((MAX_SIDE, MAX_SIDE), Image.LANCZOS)
    if os.path.exists(dest) and looks_same(Image.open(dest), img):
        return
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    img.save(dest, 'JPEG', quality=QUALITY, optimize=True, progressive=True)


def main(path):
    rows = json.load(open(path))
    out = {c: [] for c in CITIES}
    keep = set()
    for r in rows:
        name, city, pid = r['name'].strip(), r['city'].strip().lower(), r['pid'].strip().upper()
        if city not in out or not pid:
            continue
        ph = pid in PLACEHOLDERS and PLACEHOLDERS[pid] != name
        rel = f'img/spin/placeholders/{pid.lower()}.jpg' if ph else f'img/spin/{city}/{slug(name)}.jpg'
        if rel not in keep:
            write(fetch(r['drive_id']), rel)
            keep.add(rel)
        out[city].append((name, '/' + rel, ph))
    for root, _, files in os.walk('img/spin'):
        for f in files:
            p = os.path.join(root, f)
            if p.endswith('.jpg') and p not in keep:
                os.remove(p)
    lines = [
        '// Spin page restaurant photos: each restaurant\'s main photo from the "BiteBook Restaurant Photos" Google Sheet',
        '// (Events tab, "Main photo"), compressed and saved under /img/spin/. Built by scripts/regen-spin-photos.py.',
        "// Names are as written in the photo sheet; matched to the backend sheet's names in lib/shop/pages.js wingPhoto().",
        '// Restaurants with no strong photo of their own use a shared placeholder wing photo (/img/spin/placeholders/);',
        '// those entries have a third value, true, so code can tell them apart (e.g. to avoid showing the same image twice).',
        'export const SPIN_PHOTOS = {',
    ]
    for c in CITIES:
        lines.append(f'  {c}: [')
        for n, p, ph in out[c]:
            lines.append(f'    [{json.dumps(n)}, {json.dumps(p)}{", true" if ph else ""}],')
        lines.append('  ],')
    lines.append('};')
    open('lib/spin-photos.js', 'w').write('\n'.join(lines) + '\n')
    changed = subprocess.run(['git', 'status', '--porcelain', 'img/spin', 'lib/spin-photos.js'],
                             capture_output=True, text=True).stdout.strip()
    print(changed or 'NO CHANGES')


if __name__ == '__main__':
    main(sys.argv[1])
