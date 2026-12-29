"""写真と、描いた頭部を並べた画像を作る（確認用）。使い方: python tools/portraits/compare.py <出力.jpg> <写真.png>:<頭部.png> ..."""
import sys
from PIL import Image

out, *pairs = sys.argv[1:]
sheet = Image.new("RGB", (1600, 800 * len(pairs)))
for k, pair in enumerate(pairs):
    photo, head = pair.split(":")
    p = Image.open(photo).convert("RGB").resize((800, 1000)).crop((0, 50, 800, 850))
    h = Image.open(head).convert("RGB").resize((1000, 1000), Image.LANCZOS).crop((120, 0, 920, 800))
    sheet.paste(p, (0, k * 800))
    sheet.paste(h, (800, k * 800))
sheet.save(out, quality=93)
