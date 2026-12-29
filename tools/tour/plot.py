"""すべての作品の間の歩きを、上から見た道筋と、頭の回る速さの図にする。
使い方: bun tools/tour/dump.ts > routes.json; python tools/tour/plot.py routes.json <出力.png>
"""

import json
import math
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

plt.rcParams["font.family"] = "Yu Gothic"
routes = json.load(open(sys.argv[1], encoding="utf-8"))
figure, axes = plt.subplots(5, 8, figsize=(30, 24))
for i, route in enumerate(routes):
    way, rate = axes[i // 4][(i % 4) * 2], axes[i // 4][(i % 4) * 2 + 1]
    t, x, z, yaw, speed = zip(*route["frames"])
    way.plot(x, z, color="tab:blue")
    # 0.5 秒ごとの頭の向き
    way.quiver(x[::5], z[::5], [math.sin(a) for a in yaw[::5]], [math.cos(a) for a in yaw[::5]], color="tab:red", scale=14, width=0.006)
    way.plot(x[0], z[0], "go")
    way.plot(x[-1], z[-1], "ks")
    way.set_aspect("equal")
    way.invert_yaxis()
    way.set_title(f"{route['from'][:8]} → {route['to'][:8]}（緑から黒へ、赤は頭の向き）", fontsize=9)
    # 右へ回るのを正に
    rate.plot(t[1:], [-math.degrees(b - a) / 0.1 for a, b in zip(yaw, yaw[1:])], label="回る速さ 度/秒（右が正）")
    rate.plot(t, speed, label="歩く速さ cm/s", alpha=0.5)
    rate.axhline(0, color="gray", lw=0.5)
    rate.set_ylim(-100, 110)
    rate.legend(fontsize=7)
figure.tight_layout()
figure.savefig(sys.argv[2], dpi=65)
