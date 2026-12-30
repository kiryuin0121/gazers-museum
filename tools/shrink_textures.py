"""画面に出る細かさに対して大きすぎる素材を、縦横半分にする（tools/optimize_assets.py などで作り直した後に流す）。

使い方（リポジトリのルートで）:
    python -I tools/shrink_textures.py

絵に最も寄る 100cm でも、画面に出るのは FHD で約 10〜13 画素/cm、4K の 150% 表示で約 17 画素/cm まで。
下の素材は 35〜160 画素/cm あり、元の大きさのままだと一番細かい段（ミップマップ）が一度も読まれないまま
GPU のメモリを占めていた。平均して半分にするので、残りの段の中身は変わらない（2026-12-30）。
元の大きさの版は assets-src/full-size/（Git の対象外）に控え、何度流しても同じ結果になる。
"""

import shutil
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "public"
FULL = ROOT / "assets-src" / "full-size"

# (public からのパス, 種類, WebP の品質。None はロスレス)
IMAGES = [
    ("models/green-man/textures/rail_color.webp", "color", 92),
    ("models/green-man/textures/rail_ao.webp", "color", 92),
    ("models/green-man/textures/rail_normal.webp", "normal", 95),
    ("paintings/girl-with-a-pearl-earring/craquelure-normal.webp", "normal", 95),
    ("paintings/kiritan/craquelure-normal.webp", "normal", 95),
    ("paintings/gallery/lady-with-an-ermine.webp", "color", 92),
]
# 目元の層（虹彩のアトラスと、初めから半分の lid-closed は除く）。シェーダーは目元の割合の座標で読む
EYE_LAYERS = ["under", "ratio", "strong", "lid-ratio", "low", "scratch"]
for painting in ["mona-lisa", "girl-with-a-pearl-earring", "kiritan"]:
    IMAGES += [(f"paintings/{painting}/eye-layers/{name}.webp", "data", None) for name in EYE_LAYERS]


def halve(image: Image.Image, kind: str) -> Image.Image:
    a = np.asarray(image).astype(np.float64)
    h, w = a.shape[0] // 2 * 2, a.shape[1] // 2 * 2
    # 奇数の端は、隣の画素と一緒に平均する
    if (h, w) != a.shape[:2]:
        a = np.asarray(image.resize((w, h), Image.BOX)).astype(np.float64)
    small = (a[0::2, 0::2] + a[1::2, 0::2] + a[0::2, 1::2] + a[1::2, 1::2]) / 4
    if kind == "normal":
        # 平均した向きを、長さ 1 に戻す
        n = small / 255 * 2 - 1
        small = (n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6) + 1) / 2 * 255
    return Image.fromarray(np.round(small).astype(np.uint8), image.mode)


for rel, kind, quality in IMAGES:
    out, full = PUBLIC / rel, FULL / rel
    if not full.exists() or Image.open(out).width >= Image.open(full).width:
        full.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(out, full)
    before = full.stat().st_size
    image = Image.open(full)
    small = halve(image, kind)
    if quality is None:
        small.save(out, "WEBP", lossless=True, exact=True, method=6)
    else:
        small.save(out, "WEBP", quality=quality, method=6)
    print(f"{rel}: {image.size} {before / 1024:.0f}KB → {small.size} {out.stat().st_size / 1024:.0f}KB")
