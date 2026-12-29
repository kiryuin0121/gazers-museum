"""仮装の絵の表面の素材を作る。build-costume.ts より先に動かす。

- craquelure-normal.webp: ひび割れの凹凸（法線マップ）
- cracks.webp: ひびの暗い線の濃さ。build-costume.ts が原画に、lib/portrait/build.ts が来館者の頭部に、同じ線を入れる
- reveal.webp: 下描きの絵が仕上がっていくとき、画素ごとに現れる順番（黒が先、白が最後）

既存の絵は、写っているひびを拾って凹凸にしている（tools/paintings/make_craquelure_normal.py）。来館者の絵で同じことをすると、
描き替える前の人物の目鼻や髪の線まで拾い、来館者の顔に別の人の輪郭が浮き出る。そこで、絵の中身とは関係のない、
板絵に出る細かいひびの網目（木目に沿って縦に長い）を計算で作る。顔では弱め、目の周りには入れず、顔立ちの見え方を変えない。

使い方（リポジトリのルートで）: python tools/portraits/surface.py <仮装の id>
"""

import json
import sys
import zlib
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.spatial import cKDTree

LONG_SIDE = 1920  # build-costume.ts の BASE_LONG_SIDE と同じ
# 網目の 1 区画の幅と高さ（mm）と濃さ。大きい割れの中に、細かい割れが途切れ途切れに入る
NETWORKS = (((17.0, 42.0), 1.0, 0.75), ((6.5, 14.0), 0.6, 0.5))
DEPTH_MM = 0.08
HEAD_STRENGTH = 0.4


def noise(rng, shape, sigma):
    field = ndimage.gaussian_filter(rng.standard_normal(shape), sigma, mode="reflect")
    return field / field.std()


def crack_lines(rng, shape, px_mm, cell_mm, width_mm):
    height, width = shape
    y, x = np.mgrid[0:height, 0:width].astype(np.float64)
    # 線がまっすぐな多角形にならないよう、場所を揺らす
    wobble = cell_mm[0] / 7 * px_mm
    x += noise(rng, shape, 24) * 1.1 * wobble + noise(rng, shape, 4) * 0.12 * px_mm
    y += noise(rng, shape, 24) * 1.5 * wobble + noise(rng, shape, 4) * 0.12 * px_mm
    cw, ch = cell_mm[0] * px_mm, cell_mm[1] * px_mm
    gx, gy = np.meshgrid(np.arange(-2, width / cw + 2), np.arange(-2, height / ch + 2))
    seeds = np.stack([gx.ravel(), gy.ravel()], 1) + rng.uniform(-0.5, 0.5, (gx.size, 2))
    distance, _ = cKDTree(seeds).query(np.stack([x.ravel() / cw, y.ravel() / ch], 1), k=2, workers=-1)
    edge = (distance[:, 1] - distance[:, 0]).reshape(shape)
    # 変わり方の緩い所で線が太ってインクの染みに見えないよう、傾きで割って本当の距離（mm）にする
    gy, gx = np.gradient(ndimage.gaussian_filter(edge, 1.0))
    near = edge / np.maximum(np.hypot(gx, gy), 0.2 / cw) / px_mm
    # 1 画素より細い線が点々に途切れないよう、わずかにぼかす
    return np.clip(1.3 * ndimage.gaussian_filter(np.clip(1.15 - near / (width_mm * 0.75), 0, 1), 0.7), 0, 1)


def eye_distance(shape, costume):
    """両目のあいだの中心からの距離（目の高さで 1 = 顔の幅のおよそ半分）と、中心の位置"""
    height, width = shape
    y, x = np.mgrid[0:height, 0:width].astype(np.float64)
    cx, cy = costume["eyesAt"]["x"] * width, costume["eyesAt"]["y"] * height
    # 切り出した範囲の一辺に対する、頭の幅の半分
    half = costume["headCrop"]["size"] / costume["size"]["width"] * width * 0.2
    return (x - cx) / half, (y - cy) / half


def cracks(rng, shape, px_mm, mask, costume):
    height, width = shape
    out = np.zeros(shape)
    for cell, strength, width_mm in NETWORKS:
        # 出方のむら: 線の一部は消える
        presence = np.clip(0.55 + 0.4 * noise(rng, shape, 60) + 0.1 * noise(rng, shape, 14), 0, 1)
        out = np.maximum(out, crack_lines(rng, shape, px_mm, cell, width_mm) * presence * strength)
    dx, dy = eye_distance(shape, costume)
    # 目の周りには入れない（虹彩とまぶたの動きに重ならず、しわにも見えない）
    away = np.clip((np.hypot(dx / 1.15, dy / 0.55) - 1) / 0.5, 0, 1)
    head = ndimage.gaussian_filter(mask, 20)
    return out * (1 - (1 - HEAD_STRENGTH) * head) * (1 - (1 - away) * head)


def face_distance(dx, dy):
    """顔の輪郭で約 1 になる距離"""
    return np.hypot(dx, np.where(dy > 0, dy / 1.55, dy / 1.15))


def soften(field, into):
    """顔の中は、色の重なりの境目を大きくぼかす"""
    sharp = ndimage.gaussian_filter(field, 2.0)
    wide = ndimage.gaussian_filter(field, 9.0)
    return sharp * (1 - into) + wide * into


def reveal_order(rng, shape, costume):
    """色が入る順番。目元 → 顔 → 髪 → 背景。

    その前に、下地の見える範囲全体に茶色の下塗りが入る（components/canvas/Painting.tsx）。
    顔の肌はほぼ一緒に色づかせ、髪から外は筆の跡でゆるく分ける
    """
    height, width = shape
    dx, dy = eye_distance(shape, costume)
    face = face_distance(dx, dy)
    centre = np.hypot(dx * 0.8, dy - 0.2)
    order = 0.5 + 0.1 * np.clip(centre / 1.2, 0, 1) + 0.4 * np.clip((face - 0.85) / 1.5, 0, 1)
    into = np.clip((1.3 - face) / 0.35, 0, 1)
    spread = 0.05 * (1 - into)
    canvas = Image.fromarray(np.round(order * 235).astype(np.uint8), "L")
    draw = ImageDraw.Draw(canvas)
    unit = costume["headCrop"]["size"] / costume["size"]["width"] * width
    count = 5200
    xs, ys = rng.uniform(0, width, count), rng.uniform(0, height * 0.62, count)
    for x, y in zip(xs, ys):
        u, v = dx[int(y), int(x)], dy[int(y), int(x)]
        value = order[int(y), int(x)] + rng.normal(0, 1) * spread[int(y), int(x)]
        near = np.clip(np.hypot(u, v) / 2, 0.4, 1)
        length = unit * rng.uniform(0.08, 0.17) * near
        thick = max(3, int(unit * rng.uniform(0.02, 0.038) * near))
        # 形に沿った筆: 顔の中心を回る向きに、ばらつきを足す
        angle = np.arctan2(v, u) + np.pi / 2 + rng.normal(0, 0.45)
        # ゆるく曲がった 1 本の筆
        t = np.linspace(-0.5, 0.5, 9)
        turn = angle + rng.normal(0, 0.9) * t
        px = x + np.cumsum(np.cos(turn)) * length / 9 - np.cos(angle) * length / 2
        py = y + np.cumsum(np.sin(turn)) * length / 9 - np.sin(angle) * length / 2
        tone = int(np.clip(value, 0, 1) * 235)
        # 毛の筋: 1 本の筆を、値の少し違う細い線の束で描く
        hairs = max(2, thick // 3)
        for k in range(hairs):
            off = (k / (hairs - 1) - 0.5) * thick
            ox, oy = -np.sin(angle) * off, np.cos(angle) * off
            # 筋ごとに、筆の始まりと終わりを少しずらす
            first, final = rng.integers(0, 3), 9 - rng.integers(0, 3)
            points = list(zip(px[first:final] + ox, py[first:final] + oy))
            shade = int(np.clip(tone + rng.normal(0, 6), 0, 235))
            draw.line(points, fill=shade, width=max(3, thick // hairs + 2), joint="curve")
    return soften(np.asarray(canvas).astype(np.float64), into)


def save(array, file, shrink=1, **options):
    image = Image.fromarray(np.round(np.clip(array, 0, 255)).astype(np.uint8))
    if shrink > 1:
        image = image.resize((image.width // shrink, image.height // shrink), Image.BOX)
    image.save(file, method=6, **options)
    print(file, f"{Path(file).stat().st_size / 1024:.0f}KB")


def main(name: str) -> None:
    folder = Path("services/portrait/costumes") / name
    costume = json.loads((folder / "costume.json").read_text(encoding="utf-8"))
    scale = LONG_SIDE / max(costume["size"].values())
    width, height = (round(costume["size"][k] * scale) for k in ("width", "height"))
    mask = Image.open(folder / "mask.png").convert("L").resize((width, height), Image.LANCZOS)
    mask = np.asarray(mask) / 255
    px_mm = width / (costume["physicalSizeCm"]["width"] * 10)
    out = Path("public/costumes") / name
    out.mkdir(parents=True, exist_ok=True)
    # 仮装ごとに違い、何度作っても同じ網目になる
    rng = np.random.default_rng(zlib.crc32(name.encode()))
    crack = cracks(rng, mask.shape, px_mm, mask, costume)
    # 絵の具の面の、ごくゆるい起伏（木目の向き）
    relief = ndimage.gaussian_filter(rng.standard_normal(mask.shape), (9, 1.6))
    height_mm = -DEPTH_MM * ndimage.gaussian_filter(crack, 0.7) + 0.005 * relief / relief.std()
    nx = -np.gradient(height_mm, axis=1) * px_mm
    ny = np.gradient(height_mm, axis=0) * px_mm
    normal = np.stack([nx, ny, np.ones_like(nx)], -1)
    normal /= np.linalg.norm(normal, axis=-1, keepdims=True)
    save((normal + 1) / 2 * 255, out / "craquelure-normal.webp", quality=92)
    # 顔の中は凹凸だけにする。暗い線は、しわや抜け毛に見える
    lines = crack * np.clip((face_distance(*eye_distance(mask.shape, costume)) - 1.05) / 0.25, 0, 1)
    save(lines * 255, out / "cracks.webp", quality=90)
    # なめらかなので、半分の大きさで足りる（GPU のメモリを 1/4 にする）
    save(reveal_order(rng, mask.shape, costume), out / "reveal.webp", shrink=2, quality=92)


main(sys.argv[1])
