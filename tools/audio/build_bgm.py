"""7 つの録音を全曲重ねてつなぎ、展示室で流す 1 本の BGM にする。

使い方（リポジトリのルートで。numpy・scipy・soundfile が必要）:
    python tools/audio/build_bgm.py [--source 素材] [--audio bgm-loop.mp3] [--info bgm.json] [--wav 確認用.wav]

入力の既定: assets-src/audio/setlist/（git 対象外。入手先は docs/credits.md）
出力の既定: public/audio/bgm-loop.mp3、data/bgm.json（折り返す位置と全体の長さ。秒）

- どの曲も全曲使う。最後の和音が消えていく間に次の曲の最初の音を入れる。
- 急に途切れる録音の終わりと、ほぼ無音になる長い休みにだけ、短く小さい響きを足す。
- 無音に近い長い休みは、底の部分だけを短く詰める。
- 音量は、曲ごとの目標にそろえたうえで、大きな起伏と急な変化だけをゆっくり縮める。
- ファイルは 1 周目の頭（重なりの無いプロムナード）から始まり、2 周目のプロムナードの中の短い休みで終わる。
  再生側は、終わったら 1 周目の同じ休み（loopStart）へ戻る。
"""

import argparse
import json
import math
import pathlib
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass

import numpy as np
import soundfile as sf
from scipy.ndimage import gaussian_filter1d
from scipy.signal import butter, fftconvolve, lfilter, resample_poly, sosfiltfilt

ROOT = pathlib.Path(__file__).resolve().parents[2]
RATE = 44100
BITRATE = 160000
# iPhone では画面側から音量を変えられないので、ファイル自体を控えめな音量にする
TARGET_LUFS = -22.0
HOP = 0.1
ENCODER_GAIN = 0.95  # MP3 の符号化（LAME）で一律に掛かる倍率。書き出す前に打ち消す


@dataclass
class Piece:
    file: str
    level: float  # 曲全体の音量（LUFS。最後に全体を TARGET_LUFS へ合わせる前の値）
    first: float  # 最初の音が鳴る時刻（元の録音の秒）
    last: float  # 次の曲の最初の音を重ねる時刻（元の録音の秒）
    squeeze: float  # 目標より大きい所を縮める割合
    lift: float  # 目標より小さい所を持ち上げる割合
    enter: tuple = ((0, 0),)  # 入りの音量（最初の音からの秒, dB）を結んだ線
    side: float = 0.0  # 左右の広がりの調整（dB）
    ring: float | None = None  # 終わりに足す響きの大きさ（dB）
    cuts: tuple = ()  # 長すぎる休みの底から抜く範囲（元の録音の秒）
    rests: tuple = ()  # 休みの直前の音にだけ足す響き（音が切れる時刻, dB）
    lift_at: tuple = ()  # 弱すぎる所を持ち上げる線（元の録音の秒, dB）
    clicks: tuple = ()  # 録音の微小な雑音を補間する範囲（左右, 始まり, 終わりの秒）
    lowcut: float = 0.0  # これより低い雑音を除く（Hz）

    def at(self, t):
        """元の録音の時刻を、休みを詰めた後の時刻に直す"""
        return t - sum(min(t, b) - a for a, b in self.cuts if t > a)


PIECES = [
    # 入りの音量は 2 周目だけに掛ける（1 周目は画面側が 3 秒かけて音量を上げる）。
    # 折り返しの休み（LOOP_SEARCH）までに必ず 0 へ戻す
    Piece("promenade.mp3", -22.0, 1.12, 99.62, 0.25, 0.20, enter=((0, -6), (6.5, -6), (8.5, -8), (14, -7.5), (19, -5), (21, -6), (26, 0)), ring=-21),
    Piece("lentement.opus", -22.5, 0.88, 132.40, 0.30, 0.25, enter=((0, -3), (6, 0)), ring=-20, rests=((97.3, -12),)),
    Piece("air.mp3", -23.0, 4.25, 176.00, 0.35, 0.35, side=-3),
    Piece("promenade4.mp3", -25.5, 1.55, 40.80, 0.50, 0.30, ring=-17, lowcut=45, cuts=((8.75, 9.60),),
          rests=((8.2, -12), (35.0, -14)), lift_at=((34.8, 0), (36, 3), (37.2, 1.5), (37.9, 1.5), (38.6, 5.5), (43, 5.5))),
    Piece("tchaikovsky.flac", -23.2, 0.85, 493.80, 0.55, 0.40, enter=((0, -3.5), (10, 0)), ring=-17,
          cuts=((487.10, 487.45), (488.65, 489.82)), rests=((486.7, -9), (488.0, -5))),
    Piece("sarabande.opus", -24.0, 1.85, 164.20, 0.35, 0.25, enter=((0, -5), (12, 0)), ring=-20,
          clicks=((1, 122.1866, 122.1925),)),
    Piece("promenade2.mp3", -28.0, 2.10, 54.40, 0.35, 0.35, ring=-17, lowcut=70),
]
LOOP_SEARCH = (27.5, 29.5)  # 折り返しに使う休みを、プロムナードのこの範囲から探す


def k_filters():
    """ITU-R BS.1770 の聴感補正を RATE に合わせて作る"""
    k = math.tan(math.pi * 1681.974450955533 / RATE)
    q, vh = 0.7071752369554196, 10 ** (3.999843853973347 / 20)
    vb = vh**0.4996667741545416
    a = 1 + k / q + k * k
    shelf = (
        [(vh + vb * k / q + k * k) / a, 2 * (k * k - vh) / a, (vh - vb * k / q + k * k) / a],
        [1, 2 * (k * k - 1) / a, (1 - k / q + k * k) / a],
    )
    k, q = math.tan(math.pi * 38.13547087602444 / RATE), 0.5003270373238773
    a = 1 + k / q + k * k
    return shelf, ([1, -2, 1], [1, 2 * (k * k - 1) / a, (1 - k / q + k * k) / a])


SHELF, HIGHPASS = k_filters()


def loudness(x, window, hop):
    weighted = lfilter(*HIGHPASS, lfilter(*SHELF, x, axis=0), axis=0)
    power = np.concatenate([[0], np.cumsum((weighted**2).sum(1))])
    w, h = int(window * RATE), int(hop * RATE)
    at = np.arange(0, len(x) - w + 1, h)
    return -0.691 + 10 * np.log10(np.maximum(power[at + w] - power[at], 0) / w + 1e-12)


def mean_db(values):
    return 10 * np.log10((10 ** (values / 10)).mean())


def integrated(x):
    values = loudness(x, 0.4, 0.1)
    values = values[values > -70]
    return mean_db(values[values > mean_db(values) - 10])


def apply_gain(x, gain, window):
    """window 秒で測った値から決めた gain（dB）を、窓の中心の時刻に合わせて掛ける"""
    at = np.arange(len(gain)) * HOP + window / 2
    return x * 10 ** (np.interp(np.arange(len(x)) / RATE, at, gain) / 20)[:, None]


def jumps(level, first):
    """各時刻で、直前の 4 秒より直後の 1.5 秒が何 dB 大きいか（level は 0.4 秒窓）"""
    out = np.zeros(len(level))
    for i in range(int((first + 3) / HOP), len(level) - 15):
        out[i] = mean_db(level[i : i + 15]) - mean_db(level[max(i - 42, 0) : i - 2])
    return out


def shape(x, piece):
    """大きな起伏と急な変化だけを縮める。拍や句の中の抑揚には触れない"""
    level = loudness(x, 3.0, HOP) - piece.level
    # 休みや終わりの響きまで追いかけて雑音を持ち上げないよう、持ち上げは 4dB まで
    gain = -piece.squeeze * np.maximum(level - 1, 0) + np.clip(piece.lift * (-4 - level), 0, 4)
    x = apply_gain(x, gaussian_filter1d(gain, 1.5 / HOP, mode="nearest"), 3.0)
    # 急に大きくなる所: 手前の 6 秒で少しずつ上げておき、入った所で下げ、8 秒かけて戻す
    for _ in range(20):
        jump = jumps(loudness(x, 0.4, HOP), piece.first)
        i = int(jump.argmax())
        if jump[i] < 6.8:
            break
        half = min(0.5 * (jump[i] - 6.0), 2.5)
        t = np.arange(len(jump)) * HOP - i * HOP
        x = apply_gain(x, np.interp(t, [-7, -1, 0.2, 2, 10], [0, half, -half, -half, 0]), 0.4)
    return x


def reverb(feed, decay, level):
    """decay 秒で 60dB 小さくなる響き。level は元の音に対する大きさ（dB）"""
    n = int(decay * 1.15 * RATE)
    t = np.arange(n) / RATE
    noise = np.random.default_rng(7).standard_normal((n, 2))
    low = sosfiltfilt(butter(2, [180, 1800], "band", fs=RATE, output="sos"), noise, axis=0)
    high = sosfiltfilt(butter(2, [1800, 5000], "band", fs=RATE, output="sos"), noise, axis=0)
    room = low * 10 ** (-3 * t / decay)[:, None] + 0.6 * high * 10 ** (-3 * t / (decay * 0.65))[:, None]
    room *= np.minimum(t / 0.03, 1)[:, None]
    room /= np.sqrt((room**2).sum(0))
    return fftconvolve(feed, room, axes=0) * 10 ** (level / 20)


def ring_out(x, piece):
    """終わりの和音と、長い休みの直前の音に、2 秒以内で消える響きを小さく足す"""
    sends = [(piece.at(t) - 0.9, piece.at(t) + 0.3, 0.4, 1.9, level) for t, level in piece.rests]
    if piece.ring is not None:
        sends.append((piece.at(piece.last) - 4, len(x) / RATE, 3, 1.4, piece.ring))
    out = np.concatenate([x, np.zeros((3 * RATE, 2))])
    for begin, end, rise, decay, level in sends:
        first = int(begin * RATE)
        feed = x[first : int(end * RATE)].copy()
        feed *= np.clip(np.arange(len(feed)) / RATE / rise, 0, 1)[:, None]
        wet = reverb(feed, decay, level)
        out[first : first + len(wet)] += wet
    return out


def cut_rests(x, piece):
    """休みの底を抜き、前後を 60ms で重ねる"""
    n = int(0.06 * RATE)
    fade = np.sqrt(np.linspace(0, 1, n))[:, None]
    for a, b in reversed(piece.cuts):
        a, b = int(a * RATE), int(b * RATE)
        joint = x[a : a + n] * fade[::-1] + x[b : b + n] * fade
        x = np.concatenate([x[:a], joint, x[b + n :]])
    return x


def repair(x, clicks, order=80, around=3000):
    """微小なパチ音を、前後の波形から予測した値（自己回帰）で置き換える"""
    for side, start, end in clicks:
        a, n = int(start * RATE), int((end - start) * RATE)
        y = x[a - around : a + n + around, side].copy()
        good = np.concatenate([y[:around], y[-around:]])
        rows = [np.lib.stride_tricks.sliding_window_view(p, order + 1) for p in (y[:around], y[-around:])]
        rows = np.concatenate(rows)
        coef = np.linalg.lstsq(rows[:, :-1], rows[:, -1], rcond=1e-6)[0]
        error = np.append(-coef, 1.0)
        lines = np.zeros((n + order, len(y)))
        for k in range(n + order):
            lines[k, around - order + k : around + 1 + k] = error
        known = np.ones(len(y), bool)
        known[around : around + n] = False
        x[a : a + n, side] = np.linalg.lstsq(lines[:, ~known], -lines[:, known] @ good, rcond=None)[0]
    return x


def load(source, piece):
    x, rate = sf.read(source / piece.file, always_2d=True)
    if rate != RATE:
        step = math.gcd(rate, RATE)
        x = resample_poly(x, RATE // step, rate // step, axis=0)
    x = repair(x, piece.clicks)
    x = cut_rests(x, piece)
    if piece.side:
        middle, side = x.mean(1), (x[:, 0] - x[:, 1]) / 2 * 10 ** (piece.side / 20)
        x = np.stack([middle + side, middle - side], 1)
    if piece.lowcut:
        x = sosfiltfilt(butter(2, piece.lowcut, "high", fs=RATE, output="sos"), x, axis=0)
    x *= 10 ** ((piece.level - integrated(x)) / 20)
    x = shape(x, piece)
    x *= 10 ** ((piece.level - integrated(x)) / 20)
    if piece.lift_at:
        at, gain = zip(*piece.lift_at)
        x *= 10 ** (np.interp(np.arange(len(x)) / RATE, [piece.at(t) for t in at], gain) / 20)[:, None]
    # 最初の音より前の雑音は、前の曲に隠れるように上げていく
    t = np.arange(len(x)) / RATE
    x *= np.clip((t - (piece.first - 0.8)) / 0.8, 0, 1)[:, None] ** 2
    if piece.ring is not None or piece.rests:
        x = ring_out(x, piece)
    # 終わりの響きの後に残る雑音を消す
    t = np.arange(len(x)) / RATE
    x *= np.cos(np.clip((t - piece.at(piece.last) - 1.0) / 2.5, 0, 1) * np.pi / 2)[:, None]
    return x


def entered(x, piece):
    at, gain = zip(*piece.enter)
    t = np.arange(len(x)) / RATE - piece.first
    return x * 10 ** (np.interp(t, at, gain) / 20)[:, None]


def drop_seek_table(path):
    """先頭の情報フレーム（粗い頭出し表）を外し、前に付く無音の長さ（秒）を返す

    固定ビットレートなので、表が無ければ位置はバイト数から正確に決まる。
    表を使うブラウザでは、折り返しの位置が 1 秒近くずれるおそれがある。
    """
    data = path.read_bytes()
    size = 144 * BITRATE // RATE + (data[2] >> 1 & 1)
    if data[:2] != b"\xff\xfb" or not (b"Info" in data[:size] or b"Xing" in data[:size]):
        raise SystemExit("MP3 の先頭が想定と違う")
    if data[size : size + 2] != b"\xff\xfb" or data[size + 2] >> 4 != 10:
        raise SystemExit("MP3 のビットレートが想定（160kbps）と違う")
    path.write_bytes(data[size:])
    return 1105 / RATE  # 符号化と復号の遅れ。情報フレームが無いと再生側で削られない


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=pathlib.Path, default=ROOT / "assets-src" / "audio" / "setlist")
    parser.add_argument("--audio", type=pathlib.Path, default=ROOT / "public" / "audio" / "bgm-loop.mp3")
    parser.add_argument("--info", type=pathlib.Path, default=ROOT / "data" / "bgm.json")
    parser.add_argument("--wav", type=pathlib.Path, help="確認用に、符号化する前の音も書き出す")
    args = parser.parse_args()

    with ProcessPoolExecutor(7) as pool:
        parts = list(pool.map(load, [args.source] * len(PIECES), PIECES))

    # 1 周目の全曲と、2 周目のプロムナードを並べる
    order = [*range(len(PIECES)), 0]
    starts = [-int((PIECES[0].first - 0.5) * RATE)]  # 頭の無音を短くする
    for before, after in zip(order, order[1:]):
        starts.append(starts[-1] + int((PIECES[before].at(PIECES[before].last) - PIECES[after].first) * RATE))
    mix = np.zeros((starts[-1] + int(LOOP_SEARCH[1] * RATE), 2))
    for k, i in enumerate(order):
        part = parts[i] if k == 0 else entered(parts[i], PIECES[i])
        begin = max(starts[k], 0)
        part = part[begin - starts[k] :][: len(mix) - begin]
        mix[begin : begin + len(part)] += part

    quiet = loudness(parts[0], 0.06, 0.01)
    lo, hi = (int(v / 0.01) for v in LOOP_SEARCH)
    rest = lo + int(quiet[lo:hi].argmin())
    inside = int((rest * 0.01 + 0.03) * RATE)
    loop_start, end = starts[0] + inside, starts[-1] + inside
    mix *= 10 ** ((TARGET_LUFS - integrated(mix[loop_start:end])) / 20)
    mix = mix[:end]
    fade = int(0.01 * RATE)
    mix[-fade:] *= np.linspace(1, 0, fade)[:, None]
    peak = 20 * np.log10(abs(mix).max())
    if peak > -1.2:
        raise SystemExit(f"ピークが高すぎる（{peak:.1f}dB）")

    # 前のファイルが開かれていても失敗しないよう、別名で書き終えてから置き換える
    work = args.audio.with_suffix(".tmp")
    sf.write(work, mix / ENCODER_GAIN, RATE, format="MP3", subtype="MPEG_LAYER_III", bitrate_mode="CONSTANT", compression_level=0.6)
    lead = drop_seek_table(work)
    duration = work.stat().st_size * 8 / BITRATE
    work.replace(args.audio)
    # 符号化で終わりに付くわずかな無音の分だけ進めた所へ戻し、拍の間隔を保つ
    trailing = duration - (end / RATE + lead)
    info = {"loopStart": round(loop_start / RATE + lead + trailing, 3), "duration": round(duration, 3)}
    args.info.write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8", newline="\n")
    if args.wav:
        sf.write(args.wav, mix, RATE, subtype="PCM_16")

    print(f"休み {rest * 0.01 + 0.03:.2f}s（{quiet[rest]:.0f} LUFS）、終わりの無音 {trailing * 1000:.0f}ms、{info}")
    print(f"全体 {integrated(mix):.1f} LUFS、最大 {peak:.1f}dB、{args.audio.stat().st_size} バイト")
    for k, i in enumerate(order):
        print(f"{(starts[k] / RATE + PIECES[i].first + lead):8.2f}s {PIECES[i].file}")


if __name__ == "__main__":
    main()
