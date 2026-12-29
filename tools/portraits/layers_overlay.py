"""layers.ts が書き出した目元に、まぶたの線と虹彩の円を重ねる（確認用）。使い方: python tools/portraits/layers_overlay.py <出力.jpg> <layers のフォルダ> ..."""
import json
import sys
from PIL import Image, ImageDraw

out, *dirs = sys.argv[1:]
rows = []
for d in dirs:
    im = Image.open(f"{d}/low.png").convert("RGB")
    plain = im.copy()
    draw = ImageDraw.Draw(im)
    for eye in json.load(open(f"{d}/shapes.json")):
        i = eye["iris"]
        r = i["radius"]
        draw.ellipse([i["x"] - r, i["y"] - r, i["x"] + r, i["y"] + r], outline=(0, 255, 255))
        for key, color in (("upper", (255, 255, 0)), ("lower", (0, 255, 0))):
            pts = [(x, y) for x, y in enumerate(eye[key]) if y is not None]
            draw.line(pts, fill=color)
    w, h = im.size
    row = Image.new("RGB", (w, h * 2))
    row.paste(plain, (0, 0))
    row.paste(im, (0, h))
    rows.append(row)
sheet = Image.new("RGB", (max(r.width for r in rows), sum(r.height for r in rows)))
y = 0
for r in rows:
    sheet.paste(r, (0, y))
    y += r.height
sheet.save(out, quality=95)
