"""展示室の素材を表示用に変換する（段階 5a）。

- ダミーの絵（と、目が動く前の作品の枠に掛ける画像）: assets-src/dummies/<id>.jpg
  → public/paintings/gallery/<id>.webp（長辺 1024px。止まって鑑賞する枠の画像は 2048px）

元画像は Wikimedia Commons から取得したもの（出所は docs/credits.md）。
実行: python -I -X utf8 tools/paintings/prepare_gallery.py
"""

from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
DUMMIES = ROOT / "assets-src" / "dummies"
OUT_PAINTINGS = ROOT / "public" / "paintings" / "gallery"

# 止まって鑑賞する枠に掛ける画像は、近くで見るので解像度を高くする
LARGE = {"girl-with-a-pearl-earring": 2048, "lady-with-an-ermine": 2048, "straw-hat": 2048}
DEFAULT_LONG_SIDE = 1024
# ダミーの置き場所の外にある元画像（止まる枠の作品）。kiritan はユーザーの自作（1264px。拡大はしない）
EXTRA_SOURCES = {"kiritan": ROOT / "assets-src" / "textures" / "kiritan.png"}


def fit_long_side(image: Image.Image, long_side: int) -> Image.Image:
    scale = long_side / max(image.size)
    if scale >= 1:
        return image
    size = (round(image.width * scale), round(image.height * scale))
    return image.resize(size, Image.Resampling.LANCZOS)


def neutral_background(image: Image.Image) -> Image.Image:
    """白貂を抱く貴婦人: 黒い背景の左右の端にある青紫のむらを、背景の黒へ戻す（青い袖と人物には触れない）。"""
    a = np.asarray(image).astype(np.float32)
    h, w = a.shape[:2]
    x = np.linspace(0, 1, w, dtype=np.float32)[None, :]
    y = np.linspace(0, 1, h, dtype=np.float32)[:, None]

    def ramp(v, lo, hi):
        t = np.clip((v - lo) / (hi - lo), 0, 1)
        return t * t * (3 - 2 * t)

    # 背景だけの範囲: 肩より上の右側、袖より右、左の端
    region = np.maximum.reduce(
        [
            ramp(x, 0.67, 0.73) * (1 - ramp(y, 0.42, 0.48)),
            np.broadcast_to(ramp(x, 0.835, 0.855), (h, w)),
            np.broadcast_to(1 - ramp(x, 0.10, 0.18), (h, w)),
        ]
    )
    ground = np.median(a[int(h * 0.12) : int(h * 0.3), int(w * 0.2) : int(w * 0.3)], axis=(0, 1))
    # 青が、赤と緑より強い分だけ背景の黒へ
    blue = a[..., 2] - np.maximum(a[..., 0], a[..., 1])
    weight = region * ramp(blue, -2, 3)
    out = a + (ground - a) * weight[..., None]
    return Image.fromarray(np.clip(out + 0.5, 0, 255).astype(np.uint8))


RETOUCH = {"lady-with-an-ermine": neutral_background}


def main() -> None:
    OUT_PAINTINGS.mkdir(parents=True, exist_ok=True)
    sources = {p.stem: p for p in sorted(DUMMIES.glob("*.jpg"))} | EXTRA_SOURCES
    for stem, source in sources.items():
        image = Image.open(source).convert("RGB")
        image = fit_long_side(image, LARGE.get(stem, DEFAULT_LONG_SIDE if stem not in EXTRA_SOURCES else 2048))
        image = RETOUCH.get(stem, lambda i: i)(image)
        target = OUT_PAINTINGS / f"{stem}.webp"
        image.save(target, "WEBP", quality=88, method=6)
        print(f"{target.relative_to(ROOT)} {image.size} {target.stat().st_size // 1024}KB")


if __name__ == "__main__":
    main()
