"""一周の「次へ」「戻る」の歩きを、上から見た道筋と、頭の向き・歩く速さの図にする。
使い方: bun tools/tour/dump.ts > routes.json; python tools/tour/plot.py routes.json <出力.png> [1=次へ | -1=戻る]
"""

import json
import math
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

plt.rcParams["font.family"] = "Yu Gothic"
data = json.load(open(sys.argv[1], encoding="utf-8"))
routes, columns = [r for r in data["routes"] if len(sys.argv) < 4 or r["step"] == int(sys.argv[3])], 2
rows = math.ceil(len(routes) / columns)
figure, axes = plt.subplots(rows, columns * 2, figsize=(22, rows * 4.2))
for i, route in enumerate(routes):
    way, angle = axes[i // columns][(i % columns) * 2], axes[i // columns][(i % columns) * 2 + 1]
    t, x, z, yaw, speed, _ = zip(*(f[:6] for f in route["frames"]))
    way.scatter(x, z, c=speed, cmap="viridis", s=8, vmin=0, vmax=100)
    # 0.5 秒ごとの頭の向き
    way.quiver(x[::5], z[::5], [math.sin(a) for a in yaw[::5]], [math.cos(a) for a in yaw[::5]], color="tab:red", scale=14, width=0.006)
    way.plot(x[0], z[0], "go")
    for name, sx, sz, facing in data["sights"]:
        way.plot([sx - 35 * math.cos(facing), sx + 35 * math.cos(facing)], [sz + 35 * math.sin(facing), sz - 35 * math.sin(facing)], color="tab:brown", lw=3)
        way.text(sx, sz, name[:9], fontsize=7, clip_on=True)
    way.set_xlim(max(x) + 260, min(x) - 260)
    way.set_ylim(min(z) - 260, max(z) + 260)
    way.set_aspect("equal")
    way.invert_xaxis()
    way.invert_yaxis()
    way.set_title(f"{route['from'][:8]} → {route['to'][:8]} 種 {route['seed']}（緑から。赤は頭、色は速さ）", fontsize=8)
    # 右へ回るのを正に
    angle.plot(t, [-math.degrees(a - yaw[0]) for a in yaw], label="頭の向き 度（右が正）")
    angle.plot(t, speed, label="歩く速さ cm/s", alpha=0.6)
    # 行く先の絵が目に入っている間
    seen = [f[6] for f in route["frames"]]
    for k, name in enumerate(seen):
        if name and (k == 0 or seen[k - 1] != name):
            end = next((j for j in range(k, len(seen)) if seen[j] != name), len(seen) - 1)
            angle.axvspan(t[k], t[end], color="tab:orange", alpha=0.18)
            angle.text(t[k], -95, name[:12], fontsize=8)
    angle.set_ylim(-240, 240)
    angle.axhline(0, color="gray", lw=0.5)
    angle.grid(alpha=0.3)
    angle.legend(fontsize=7)
figure.tight_layout()
figure.savefig(sys.argv[2], dpi=70)
