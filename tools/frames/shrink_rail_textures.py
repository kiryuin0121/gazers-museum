"""彫刻の額縁の質感（4096×1024 が 3 枚）から、スマホとタブレット向けの半分の大きさの版を作る。

使い方（リポジトリのルートで、質感を作り直した後に）:
    python -I tools/frames/shrink_rail_textures.py

4096px は約 37 画素/cm。スマホの画面は、いちばん近寄っても約 14 画素/cm までで、
元の大きさのままだと GPU のメモリを 64MB 使う（半分の大きさで 16MB。2026-12-30）。
どちらを読むかは lib/railFrames.ts の railTextures で決める。
"""

from pathlib import Path

import numpy as np
from PIL import Image

DIR = Path(__file__).resolve().parents[2] / "public" / "models" / "green-man" / "textures"

for name in ("rail_color", "rail_normal", "rail_ao"):
    image = Image.open(DIR / f"{name}.webp").convert("RGB")
    small = image.resize((image.width // 2, image.height // 2), Image.BOX)
    if name == "rail_normal":
        # 平均した向きを、長さ 1 に戻す
        n = np.asarray(small).astype(np.float64) / 255 * 2 - 1
        n /= np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-6)
        small = Image.fromarray(np.round((n + 1) / 2 * 255).astype(np.uint8))
    out = DIR / f"{name}_half.webp"
    small.save(out, quality=92, method=6)
    print(out.name, small.size, f"{out.stat().st_size / 1024:.0f}KB")
