"""重い革靴で木の床を歩いた録音から、続けて歩いている区間を抜き出し、足が着く時刻の表を作る。

使い方（リポジトリのルートで。numpy、scipy、soundfile が要る）:
    python tools/audio/prepare_footsteps.py

入力（freesound の試聴用 MP3 を assets-src/audio/footsteps/ に置く。CC0。docs/credits.md）:
    804598 footsteps Logellou1、804599 footstepsLogellou2（nicotep）:
    フランスの芸術センターの大きな部屋の寄木の床を、重い革靴で、普通の歩調で歩く
出力:
    public/audio/footsteps.wav  続けて歩いた区間をつないだもの（モノラル 16bit 24kHz）
    data/footsteps.json         区間ごとの、かかとが着く時刻（秒）。lib/footsteps.ts が読む

1 歩を短い打撃音に切り詰めない。かかとに体重が乗る低い音 → つま先へ移る音 → 床の鳴りと部屋の響き → 次の足の直前の蹴り出し、
までが 1 歩の音で、体重を感じるのは打った後の 0.3〜0.4 秒の部分（2026-12-28、短く切った音は軽く機械的と言われた）
"""

import json
import pathlib

import numpy as np
import soundfile as sf
from scipy.signal import butter, find_peaks, resample_poly, sosfilt, sosfiltfilt

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / "assets-src" / "audio" / "footsteps"
SOURCES = ["804598-footsteps-logellou1.mp3", "804599-footsteps-logellou2.mp3"]
WAV = ROOT / "public" / "audio" / "footsteps.wav"
TABLE = ROOT / "data" / "footsteps.json"
RATE_OUT = 24000

# 体重が乗る音の帯域（Hz）。ここの立ち上がりを、かかとが着く時刻とする
WEIGHT_BAND = (70, 260)
# 続けて歩いているとみなす、歩の間隔（秒）と、強さの中央値からの外れ（dB）
INTERVAL_S = (0.62, 1.0)
LEVEL_SPREAD_DB = 7
MIN_RUN = 4
MAX_STEPS = 24
# 区間の前後の余白（秒）
HEAD_S = 0.1
TAIL_S = 0.95


def heel_strikes(x, rate):
    hop = rate // 200
    low = sosfiltfilt(butter(2, WEIGHT_BAND, "band", fs=rate, output="sos"), x)
    e = np.array([np.mean(low[i : i + hop] ** 2) for i in range(0, len(low) - hop, hop)])
    d = 10 * np.log10(np.convolve(e, np.ones(8) / 8, "same") + 1e-12)
    peaks, _ = find_peaks(d, distance=int(0.5 * 200), prominence=10)
    out = []
    for p in peaks:
        # 山から、山より 9dB 小さい所まで戻った点を立ち上がりとする
        i = p
        while i > 0 and d[i] > d[p] - 9 and p - i < 30:
            i -= 1
        out.append((i / 200, d[p]))
    return out


def runs(strikes):
    median = np.median([v for _, v in strikes])
    found, run = [], []
    for t, v in strikes:
        ok = abs(v - median) <= LEVEL_SPREAD_DB
        if run and ok and INTERVAL_S[0] <= t - run[-1][0] <= INTERVAL_S[1]:
            run.append((t, v))
        else:
            found.append(run)
            run = [(t, v)] if ok else []
    found.append(run)
    return [r for r in found if len(r) >= MIN_RUN]


def main() -> None:
    candidates = []
    for name in SOURCES:
        x, rate = sf.read(SRC / name, always_2d=True)
        x = sosfilt(butter(3, 45, "high", fs=rate, output="sos"), x[:, 0])
        for run in runs(heel_strikes(x, rate)):
            candidates.append((x, rate, run))
    candidates.sort(key=lambda c: -len(c[2]))

    parts, table, at, count = [], [], 0.0, 0
    for x, rate, run in candidates:
        run = run[: MAX_STEPS - count]
        if len(run) < MIN_RUN:
            continue
        a = int((run[0][0] - HEAD_S) * rate)
        # 最後の歩は、次の歩が入らないよう平均の間隔までにする
        b = min(len(x), int((run[-1][0] + TAIL_S) * rate))
        y = resample_poly(x[a:b], RATE_OUT, rate)
        ramp = int(0.03 * RATE_OUT)
        y[:ramp] *= np.linspace(0, 1, ramp)
        y[-ramp:] *= np.linspace(1, 0, ramp)
        parts.append(y)
        # 強さ: 録音の中の歩ごとの差（マイクとの距離で変わる分）を、半分だけならす倍率
        median = np.median([v for _, v in run])
        table.append(
            [
                {"at": round(at + t - run[0][0] + HEAD_S, 3), "gain": round(float(10 ** ((median - v) * 0.5 / 20)), 2)}
                for t, v in run
            ]
        )
        at += len(y) / RATE_OUT
        count += len(run)
        print(f"{len(run)} 歩 間隔 {np.diff([t for t, _ in run]).round(2)} 強さ {[round(v) for _, v in run]}")
        if count >= MAX_STEPS:
            break
    out = np.concatenate(parts)
    out *= 0.9 / np.abs(out).max()
    sf.write(WAV, out, RATE_OUT, subtype="PCM_16")
    TABLE.write_text(json.dumps({"runs": table}, indent=2) + "\n", encoding="utf-8", newline="\n")
    print("wrote", WAV, WAV.stat().st_size, f"{len(out) / RATE_OUT:.1f}s {count} 歩")


main()
