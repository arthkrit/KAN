"""Build the KAN sprite sheet: three cut-out pouches, five coffee-bean sprites, logo marks.
Writes src/kan/sheet.webp and src/kan/sheet.json (crop boxes in sheet pixels)."""
import json, math, os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from scipy import ndimage

D = os.path.join(os.path.dirname(__file__), 'kan')
POUCH_W = 640          # width of each pouch cell on the sheet
GAP = 24


# Tagline rows of "KAHO ARABICA NORTHERN" in each source photo (y0, y1), measured from the photos.
TAGLINE = {'1.jpg': (575, 585), '2.jpg': (537, 548), '3.jpg': (567, 577)}


def fix_tagline(im, y0, y1):
    """Re-letter KAHO -> KHAO by swapping the A and H glyphs, keeping the original lettering."""
    a = np.asarray(im).astype(np.float32).copy()
    lum = a @ np.array([.299, .587, .114], np.float32)
    band = lum[y0 - 1:y1 + 2, 380:880] > 55
    cols = np.where(band.any(0))[0] + 380
    # group columns into glyphs (gaps of >= 2 dark columns split glyphs)
    glyphs, start, prev = [], cols[0], cols[0]
    for c in cols[1:]:
        if c - prev > 3: glyphs.append((start, prev)); start = c
        prev = c
    glyphs.append((start, prev))
    (ax0, ax1), (hx0, hx1) = glyphs[1], glyphs[2]          # K [A] [H] O
    Y0, Y1 = y0 - 2, y1 + 3
    def patch(x0, x1): return a[Y0:Y1, x0 - 1:x1 + 2].copy()
    pa, ph = patch(ax0, ax1), patch(hx0, hx1)
    # clear the A..H span with the matte background taken from just below the tagline
    bg = np.median(a[y1 + 3:y1 + 7, ax0 - 2:hx1 + 3], axis=0)
    a[Y0:Y1, ax0 - 2:hx1 + 3] = bg[None, :, :]
    ca, ch = (ax0 + ax1) / 2, (hx0 + hx1) / 2
    for p, cx in ((ph, ca), (pa, ch)):                     # H goes where A was, A where H was
        w = p.shape[1]; x = int(round(cx - (w - 1) / 2))
        a[Y0:Y1, x:x + w] = np.maximum(a[Y0:Y1, x:x + w], p)
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


def load(path):
    im = Image.open(path).convert('RGB')
    name = os.path.basename(path)
    return fix_tagline(im, *TAGLINE[name]) if name in TAGLINE else im


def cutout(path):
    im = load(path)
    a = np.asarray(im).astype(np.float32)
    mx, mn = a.max(2), a.min(2)
    sat = (mx - mn) / np.maximum(mx, 1)
    lum = a @ np.array([.299, .587, .114], np.float32)
    fg = (lum < 80) | ((sat > .28) & (lum > 30))
    fg = ndimage.binary_closing(fg, iterations=2)
    fg = ndimage.binary_fill_holes(fg)
    fg = ndimage.binary_opening(fg, iterations=5)
    # keep the biggest component (the pouch)
    lab2, n = ndimage.label(fg)
    sizes = ndimage.sum(fg, lab2, range(1, n + 1))
    fg = lab2 == (1 + int(np.argmax(sizes)))
    fg = ndimage.binary_fill_holes(fg)
    fg = ndimage.binary_erosion(fg, iterations=1)
    alpha = Image.fromarray((fg * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(.8))
    ys, xs = np.where(fg)
    box = (xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)
    rgba = im.convert('RGBA'); rgba.putalpha(alpha)
    return rgba.crop(box)


def bean(size, col, rot, seed):
    """Supersampled roasted coffee bean with a centre crease."""
    S = size * 4
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    w, h = S * .62, S * .86
    x0, y0 = (S - w) / 2, (S - h) / 2
    r, g, b = col
    # body with simple radial shading (concentric ellipses)
    steps = 26
    for i in range(steps):
        t = i / steps
        k = .55 + .75 * t
        c = (min(255, int(r * k)), min(255, int(g * k)), min(255, int(b * k)), 255)
        ix, iy = w * .5 * t * .75, h * .5 * t * .75
        d.ellipse([x0 + ix - w * .06 * t, y0 + iy - h * .08 * t, x0 + w - ix - w * .06 * t, y0 + h - iy - h * .08 * t], fill=c)
    # crease
    pts = []
    for i in range(41):
        t = i / 40
        yy = y0 + h * (.1 + .8 * t)
        xx = S / 2 + math.sin(t * math.pi * 1.6 + seed) * w * .07
        pts.append((xx, yy))
    d.line(pts, fill=(int(r * .25), int(g * .2), int(b * .18), 255), width=int(S * .045), joint='curve')
    d.line([(x + S * .018, y) for x, y in pts], fill=(min(255, int(r * 1.5)), min(255, int(g * 1.45)), min(255, int(b * 1.4)), 120), width=int(S * .012))
    img = img.rotate(rot, resample=Image.BICUBIC, expand=False)
    return img.resize((size, size), Image.LANCZOS)


def cluster(cell, col, n, seed):
    rnd = np.random.default_rng(seed)
    img = Image.new('RGBA', (cell, cell), (0, 0, 0, 0))
    spots = [(.5, .5)] if n == 1 else [(.5 + .27 * math.cos(i * 2.4 + seed), .5 + .25 * math.sin(i * 2.4 + seed)) for i in range(n - 1)] + [(.5, .52)]
    for (cx, cy) in spots:
        s = int(cell * (.62 if n == 1 else .46))
        shade = .85 + .3 * rnd.random()
        c = tuple(int(v * shade) for v in col)
        b = bean(s, c, float(rnd.uniform(-70, 70)), float(rnd.uniform(0, 6)))
        img.alpha_composite(b, (int(cx * cell - s / 2), int(cy * cell - s / 2)))
    return img


def logo(path):
    im = load(path)
    full = im.crop((415, 335, 836, 596))
    a = np.asarray(full).astype(np.float32)
    lum = a @ np.array([.299, .587, .114], np.float32)
    al = np.clip((lum - 70) / 140, 0, 1)
    out = np.zeros(a.shape[:2] + (4,), np.uint8)
    out[..., :3] = 255
    out[..., 3] = (al * 255).astype(np.uint8)
    img = Image.fromarray(out, 'RGBA')
    bb = img.getbbox()
    img = img.crop(bb)
    return img


pouches = [cutout(os.path.join(D, f'{i}.jpg')) for i in (2, 1, 3)]   # light, medium, dark
pw = max(p.width for p in pouches); ph = max(p.height for p in pouches)
scale = POUCH_W / pw
CW, CH = POUCH_W, round(ph * scale)
cells = []
for p in pouches:
    p = p.resize((round(p.width * scale), round(p.height * scale)), Image.LANCZOS)
    c = Image.new('RGBA', (CW, CH), (0, 0, 0, 0))
    c.alpha_composite(p, ((CW - p.width) // 2, CH - p.height))   # bottom-aligned, centred
    cells.append(c)

BEAN = 300
beans = [
    cluster(BEAN, (150, 104, 66), 4, 1),   # 0 light roast cluster
    cluster(BEAN, (112, 70, 40), 4, 2),    # 1 medium roast cluster
    cluster(BEAN, (66, 38, 24), 4, 3),     # 2 dark roast cluster
    cluster(BEAN, (96, 58, 34), 1, 4),     # 3 single bean
    cluster(BEAN, (128, 84, 50), 3, 5),    # 4 small trio
]
lg = logo(os.path.join(D, '1.jpg'))
lg = lg.resize((round(lg.width * 1.6), round(lg.height * 1.6)), Image.LANCZOS)
# mountain-only mark = top part of the logo above the lettering
mark_h = round(lg.height * .40)
mark = lg.crop((0, 0, lg.width, mark_h))
mark = mark.crop(mark.getbbox())

W = 3 * CW + 4 * GAP
H = GAP + CH + GAP + BEAN + GAP + max(lg.height, mark.height) + GAP
sheet = Image.new('RGBA', (W, H), (0, 0, 0, 0))
boxes = {'pouch': [], 'bits': []}
for i, c in enumerate(cells):
    x = GAP + i * (CW + GAP)
    sheet.alpha_composite(c, (x, GAP)); boxes['pouch'].append([x, GAP, CW, CH])
y2 = GAP + CH + GAP
x = GAP
for b in beans:
    sheet.alpha_composite(b, (x, y2)); boxes['bits'].append([x, y2, BEAN, BEAN]); x += BEAN + GAP
y3 = y2 + BEAN + GAP
sheet.alpha_composite(lg, (GAP, y3)); boxes['logo'] = [GAP, y3, lg.width, lg.height]
mx = GAP + lg.width + GAP
sheet.alpha_composite(mark, (mx, y3)); boxes['mark'] = [mx, y3, mark.width, mark.height]
boxes['size'] = [W, H]
sheet.save(os.path.join(D, 'sheet.webp'), 'WEBP', quality=88, method=6)
sheet.save(os.path.join(D, 'sheet_preview.png'))
json.dump(boxes, open(os.path.join(D, 'sheet.json'), 'w'))
print(json.dumps(boxes), os.path.getsize(os.path.join(D, 'sheet.webp')))
