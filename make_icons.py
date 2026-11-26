"""Render the original Picnic Sparkle app icon (smiling apple + rainbow sparkle swoosh)."""
from PIL import Image, ImageDraw, ImageFilter
import math

S = 1024  # supersampled master

def lerp(a, b, t): return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))

def master(content_scale=1.0):
    im = Image.new('RGBA', (S, S))
    d = ImageDraw.Draw(im)
    top, bot = (63, 180, 245), (190, 238, 255)
    for y in range(S):
        d.line([(0, y), (S, y)], fill=lerp(top, bot, y / S) + (255,))
    # grass hill
    d.ellipse([-300, int(S * 0.72), S + 300, int(S * 1.6)], fill=(110, 207, 79, 255))
    d.ellipse([-200, int(S * 0.8), S + 200, int(S * 1.7)], fill=(79, 179, 58, 255))
    cs = content_scale
    cx, cy = S * 0.5, S * 0.53
    r = S * 0.3 * cs
    # rainbow swoosh behind apple
    sw = Image.new('RGBA', (S, S), (0, 0, 0, 0)); sd = ImageDraw.Draw(sw)
    cols = [(255, 90, 110), (255, 170, 60), (255, 230, 80), (120, 220, 90), (90, 190, 255), (170, 120, 255)]
    band = int(S * 0.028 * cs)
    for i, c in enumerate(cols):
        rr = S * 0.62 * cs - i * band
        box = [cx - rr - S * 0.2 * cs, cy - rr + S * 0.05 * cs, cx + rr - S * 0.2 * cs, cy + rr + S * 0.05 * cs]
        sd.arc(box, 200, 330, fill=c + (255,), width=band + 2)
    im.alpha_composite(sw)
    # apple body (two lobes + bottom)
    body = Image.new('RGBA', (S, S), (0, 0, 0, 0)); bd = ImageDraw.Draw(body)
    red, dark = (234, 58, 50, 255), (176, 30, 31, 110)
    bd.ellipse([cx - r * 1.02, cy - r * 0.9, cx + r * 0.12, cy + r * 0.95], fill=red)
    bd.ellipse([cx - r * 0.12, cy - r * 0.9, cx + r * 1.02, cy + r * 0.95], fill=red)
    bd.ellipse([cx - r * 0.75, cy - r * 0.3, cx + r * 0.75, cy + r * 1.0], fill=red)
    shade = Image.new('RGBA', (S, S), (0, 0, 0, 0)); shd = ImageDraw.Draw(shade)
    shd.ellipse([cx + r * 0.2, cy + r * 0.1, cx + r * 1.7, cy + r * 1.6], fill=dark)
    shade = shade.filter(ImageFilter.GaussianBlur(S * 0.08))
    mask = body.split()[3]
    body.alpha_composite(Image.composite(shade, Image.new('RGBA', (S, S), (0, 0, 0, 0)), mask))
    hl = Image.new('RGBA', (S, S), (0, 0, 0, 0)); hd = ImageDraw.Draw(hl)
    hd.ellipse([cx - r * 0.75, cy - r * 0.65, cx - r * 0.2, cy - r * 0.35], fill=(255, 255, 255, 170))
    body.alpha_composite(hl)
    outline = mask.filter(ImageFilter.MaxFilter(int(S * 0.02) | 1))
    ol = Image.new('RGBA', (S, S), (156, 27, 27, 255)); ol.putalpha(outline)
    im.alpha_composite(ol); im.alpha_composite(body)
    d = ImageDraw.Draw(im)
    # stem + leaf
    d.line([(cx, cy - r * 0.75), (cx + r * 0.12, cy - r * 1.12)], fill=(122, 74, 30, 255), width=int(r * 0.12))
    lx, ly = cx + r * 0.1, cy - r * 1.0
    leaf = [(lx + math.cos(a) * r * 0.32 + r * 0.3, ly + math.sin(a) * r * 0.14 - r * 0.08) for a in [i / 40 * 2 * math.pi for i in range(40)]]
    d.polygon(leaf, fill=(92, 194, 58, 255), outline=(47, 138, 34, 255))
    # face
    ex = r * 0.3; ey = cy + r * 0.05
    for sx in (-1, 1):
        d.ellipse([cx + sx * ex - r * 0.12, ey - r * 0.15, cx + sx * ex + r * 0.12, ey + r * 0.15], fill=(43, 26, 18, 255))
        d.ellipse([cx + sx * ex - r * 0.07, ey - r * 0.12, cx + sx * ex + r * 0.0, ey - r * 0.05], fill=(255, 255, 255, 255))
        d.ellipse([cx + sx * r * 0.55 - r * 0.13, ey + r * 0.18, cx + sx * r * 0.55 + r * 0.13, ey + r * 0.32], fill=(255, 140, 160, 200))
    d.chord([cx - r * 0.24, ey + r * 0.05, cx + r * 0.24, ey + r * 0.5], 0, 180, fill=(122, 45, 28, 255))
    # sparkles
    def star(x, y, ro, col):
        pts = []
        for i in range(8):
            rr = ro if i % 2 == 0 else ro * 0.35
            a = i * math.pi / 4 - math.pi / 2
            pts.append((x + math.cos(a) * rr, y + math.sin(a) * rr))
        d.polygon(pts, fill=col)
    star(cx + r * 1.05, cy - r * 0.85, r * 0.28, (255, 255, 255, 255))
    star(cx + r * 1.35, cy - r * 0.3, r * 0.15, (255, 243, 107, 255))
    star(cx - r * 1.15, cy + r * 0.55, r * 0.17, (255, 158, 240, 255))
    return im

for name, size, scale in [('icon-512.png', 512, 1.0), ('icon-192.png', 192, 1.0), ('apple-touch-icon.png', 180, 1.0), ('icon-maskable-512.png', 512, 0.78)]:
    m = master(scale).resize((size, size), Image.LANCZOS).convert('RGB')
    m.save('icons/' + name, 'PNG', optimize=True)
    print('wrote', name, m.size)
