import { smoothstep, wrapAngle } from "./motion";

// 作品から作品へ歩く動きの計画（2026-12-30 に作り直した）。描画に依存しない。
//
// 以前は、道筋・合流・見る先・進む向きを別々の式で毎フレーム混ぜていて、頭の向きが 1 回の歩きの中で
// 右 → 左 → 右 → 左と振れた（モナリザ → 耳飾りで、右 58 → 左 5 → 右 22 → 左 14 度/秒）。
// いまは歩き出すときに、着くまでの位置と頭の向きを一続きの動きとして決める:
// - 位置: 立っている所から行く先まで（敷居があればその真ん中を通る）1 本の曲線を、一山の速さで歩く。
//   歩いている途中で行く先が変わったら、今の速度を消していく動きと、新しい曲線を歩く動きを重ねる
//   （動いている途中で目標が変わったときの人の動きは、2 つの動きの和でよく表せる。Flash & Henis 1991）
// - 頭の向き: 「速く歩いている間は進む向きから大きく外れない」「着く前に行く先の絵を見る」を満たす中で、
//   向きの変わり方の急さ（躍度）と、行きつ戻りつが最も小さい動きを、最小化の計算で 1 つ選ぶ

export type Point = { x: number; z: number };

const rad = Math.PI / 180;
// 両端で速さも加速も 0 になる 0〜1 の動き
export const smoother = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (10 - 15 * t + 6 * t * t);
};
// smoother の積分（0〜x）
const smootherArea = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t ** 4 * (2.5 - 3 * t + t * t) + Math.max(0, x - 1);
};
const headingOf = (dx: number, dz: number) => Math.atan2(dx, dz);

// ---- 位置の曲線 ----

// 出る・着く向きを、行く先へまっすぐの向きから曲げる割合と上限（出るときは絵から離れる側、着くときは絵に向かう側へ）
const TILT_SHARE = 0.3;
const TILT_MAX = 20 * rad;
// 背中の側へ向かうほど、体を回す側へふくらんで出る。ほぼ真後ろなら、どちらへ回ってもよい
const BEHIND: [number, number] = [105 * rad, 150 * rad];
const EITHER_SIDE = 160 * rad;
const TURN_OUT = 22 * rad;
// 敷居をくぐる道筋では、途中でも向きが変わるので、両端の曲げを弱める割合
const VIA_SHARE = 0.45;
const CURVE_SAMPLES = 160;

export type Curve = {
  length: number;
  // 出たところからの距離 d の点と、進む向き
  at(d: number): Point & { heading: number };
};

// 点を通る 3 次スプライン（両端の向きを決める）を、弧長で引けるようにする
function spline(points: Point[], h0: number, h1: number): Curve {
  const n = points.length - 1;
  const spans = points
    .slice(1)
    .map((p, i) =>
      Math.max(1e-3, Math.hypot(p.x - points[i].x, p.z - points[i].z)),
    );
  // 各点での傾き（真ん中の点は 1 つだけなので、曲率が続く条件をそのまま解く）
  const slope: Point[] = points.map(() => ({ x: 0, z: 0 }));
  slope[0] = { x: Math.sin(h0), z: Math.cos(h0) };
  slope[n] = { x: Math.sin(h1), z: Math.cos(h1) };
  if (n === 2) {
    const [a, b] = spans;
    for (const k of ["x", "z"] as const)
      slope[1][k] =
        ((3 * (points[1][k] - points[0][k]) * b) / a +
          (3 * (points[2][k] - points[1][k]) * a) / b -
          b * slope[0][k] -
          a * slope[2][k]) /
        (2 * (a + b));
  }
  const point = (i: number, u: number): Point => {
    const h = spans[i];
    const [p, q, m0, m1] = [points[i], points[i + 1], slope[i], slope[i + 1]];
    const u2 = u * u;
    const u3 = u2 * u;
    const f = (k: "x" | "z") =>
      (2 * u3 - 3 * u2 + 1) * p[k] +
      (u3 - 2 * u2 + u) * h * m0[k] +
      (3 * u2 - 2 * u3) * q[k] +
      (u3 - u2) * h * m1[k];
    return { x: f("x"), z: f("z") };
  };
  const tangent = (i: number, u: number): number => {
    const h = spans[i];
    const [p, q, m0, m1] = [points[i], points[i + 1], slope[i], slope[i + 1]];
    const f = (k: "x" | "z") =>
      (6 * u * u - 6 * u) * (p[k] - q[k]) +
      (3 * u * u - 4 * u + 1) * h * m0[k] +
      (3 * u * u - 2 * u) * h * m1[k];
    return headingOf(f("x"), f("z"));
  };
  // 弧長の表（媒介変数は、区間の番号 + 0〜1）
  const total = n * CURVE_SAMPLES;
  const locate = (x: number): [number, number] => {
    const i = Math.min(n - 1, Math.floor(x));
    return [i, x - i];
  };
  const lengths = [0];
  let last = point(0, 0);
  for (let i = 1; i <= total; i++) {
    const next = point(...locate(i / CURVE_SAMPLES));
    lengths.push(lengths[i - 1] + Math.hypot(next.x - last.x, next.z - last.z));
    last = next;
  }
  const length = lengths[total];
  return {
    length,
    at: (d) => {
      const q = Math.min(Math.max(d, 0), length);
      let lo = 0;
      let hi = total;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (lengths[m] <= q) lo = m;
        else hi = m;
      }
      const t = (q - lengths[lo]) / Math.max(1e-9, lengths[hi] - lengths[lo]);
      const at = locate((lo + t) / CURVE_SAMPLES);
      return { ...point(...at), heading: tangent(...at) };
    },
  };
}

// from から to（着いたら向き toFacing）まで
export function buildCurve(options: {
  from: Point;
  // 今の頭の向きと、体が出ていきやすい向き（立っていたら絵から離れる向き、歩いていたら今の進む向き）
  yaw: number;
  leave: number;
  to: Point;
  toFacing: number;
  // 間で通る点（敷居の真ん中など）
  via: Point | null;
  // ほぼ真後ろへ向かうときに体を回す側（向きの角度が増える側が 1）
  turnSide: number;
  jitter: number;
}): Curve & { eitherSide: boolean } {
  const { from, yaw, leave, to, toFacing, via, turnSide, jitter } = options;
  const points = via ? [from, via, to] : [from, to];
  const chord = (a: Point, b: Point) => headingOf(b.x - a.x, b.z - a.z);
  const first = chord(points[0], points[1]);
  const last = chord(points[points.length - 2], points[points.length - 1]);
  const tilt = (toward: number, base: number) =>
    Math.min(
      TILT_MAX,
      Math.max(-TILT_MAX, wrapAngle(toward - base) * TILT_SHARE),
    );
  const share = via ? VIA_SHARE : 1;
  const turn = wrapAngle(first - yaw);
  const eitherSide = Math.abs(turn) > EITHER_SIDE;
  const side = eitherSide ? turnSide : Math.sign(turn);
  const behind = smoothstep(...BEHIND, Math.abs(turn));
  const h0 =
    first +
    share * (tilt(leave, first) * (1 - behind) - side * TURN_OUT * behind) +
    jitter;
  const h1 = last + share * tilt(toFacing, last);
  return { ...spline(points, h0, h1), eitherSide };
}

// ---- 速さ ----

// 普段の歩く速さ（cm/s）と、遠くへ行くときの速さ。長い道のりほど、少し足早に歩く
const STROLL = 80;
const BRISK = 100;
const BRISK_CM: [number, number] = [400, 900];
// 歩き出して普段の速さになるまで（秒）: 行く先が前にあるとき・背中にあるとき
const RISE_S: [number, number] = [1.7, 3.7];
// 止まるまで（秒）。最後の 2〜3 歩で体重を受け止める
const FALL_S = 2.9;
// 横から近づく絵（同じ壁の絵など）では、向き直る時間が要るので、早めにゆるめる（秒）
const FALL_ASIDE_S = 1.1;
// 今の速度を消す時間（秒）
export const COAST_S = 1.5;

export type Pace = {
  duration: number;
  // 時刻 t に、歩き終えた距離と速さ
  at(t: number): { d: number; v: number };
};

// stretch: 歩き出しと止まり方を、この割合だけゆっくりにする（頭を大きく回すのに時間が要るとき）
export function buildPace(
  length: number,
  away: number,
  jitter: number,
  stretch: number,
  // 着くときに、進む向きが絵の方からどれだけ外れているか（ラジアン）
  aside: number,
): Pace {
  const cruise =
    (STROLL + (BRISK - STROLL) * smoothstep(...BRISK_CM, length)) *
    (1 + jitter);
  let rise = RISE_S[0] + (RISE_S[1] - RISE_S[0]) * smoothstep(0.5, 2.8, away);
  rise *= stretch;
  let fall =
    (FALL_S + FALL_ASIDE_S * smoothstep(0.6, 1.2, aside)) *
    (1 + (stretch - 1) / 2);
  // 短い道のりでは、速さが上がりきらない（時間も少し縮める）
  const need = ((rise + fall) / 2) * cruise;
  const share = Math.min(1, length / need);
  const k = Math.max(Math.sqrt(share), Math.min(1, (stretch - 1) * 2));
  rise *= k;
  fall *= k;
  const top = share < 1 ? (2 * length) / (rise + fall) : cruise;
  const flat = Math.max(0, length / top - (rise + fall) / 2);
  const duration = rise + flat + fall;
  return {
    duration,
    at: (t) => {
      const x = Math.min(Math.max(t, 0), duration);
      const up = smoother(x / rise);
      const down = smoother((x - rise - flat) / fall);
      return {
        d:
          top *
          (rise * smootherArea(x / rise) -
            fall * smootherArea(Math.max(0, x - rise - flat) / fall)),
        v: top * (up - down),
      };
    },
  };
}

// 曲がりのきつい所では、速さを落とす。この半径（cm）より小さく曲がると、速さは半径の平方根に従って落ちる
const BEND_RADIUS_CM = 190;
const BEND_SLOWEST = 0.6;
// 曲がりの前後の、この距離（cm）にわたって、なめらかに速さを変える
const BEND_SPREAD_CM = 90;

export function easeBends(pace: Pace, curve: Curve): Pace {
  const STEP_CM = 10;
  const n = Math.max(2, Math.ceil(curve.length / STEP_CM));
  const want: number[] = [];
  let before = curve.at(0).heading;
  for (let i = 0; i <= n; i++) {
    const { heading } = curve.at(((i + 1) * curve.length) / n);
    const bend = Math.abs(wrapAngle(heading - before)) / (curve.length / n);
    before = heading;
    want.push(
      Math.max(BEND_SLOWEST, Math.min(1, 1 / Math.sqrt(bend * BEND_RADIUS_CM))),
    );
  }
  const reach = Math.ceil(BEND_SPREAD_CM / (curve.length / n));
  const slow = want.map((_, i) => {
    let sum = 0;
    let weight = 0;
    for (let j = -reach; j <= reach; j++) {
      const w = 1 + Math.cos((Math.PI * j) / (reach + 1));
      sum += w * want[Math.min(n, Math.max(0, i + j))];
      weight += w;
    }
    return sum / weight;
  });
  const factor = (d: number) => {
    const x = Math.min(n - 1e-9, Math.max(0, (d / curve.length) * n));
    const i = Math.floor(x);
    const u = smoothstep(0, 1, x - i);
    return slow[i] + (slow[i + 1] - slow[i]) * u;
  };
  // 元の時刻 → 速さを落とした後の時刻
  const TICK_S = 1 / 60;
  const count = Math.ceil(pace.duration / TICK_S);
  const tick = pace.duration / count;
  const times = [0];
  for (let i = 1; i <= count; i++)
    times.push(times[i - 1] + tick / factor(pace.at((i - 0.5) * tick).d));
  const duration = times[count];
  return {
    duration,
    at: (t) => {
      const q = Math.min(Math.max(t, 0), duration);
      let lo = 0;
      let hi = count;
      while (hi - lo > 1) {
        const m = (lo + hi) >> 1;
        if (times[m] <= q) lo = m;
        else hi = m;
      }
      const u = (q - times[lo]) / (times[hi] - times[lo]);
      const { d, v } = pace.at((lo + u) * tick);
      return { d, v: v * factor(d) };
    },
  };
}

// ---- 頭の向き ----

// 計画の刻み（秒）
const KNOT_S = 0.1;
// 進む向きから外れてよい角度: ほぼ止まっているとき・普段の速さのとき（これより外れると横歩きに見える）
const STRAFE: [number, number] = [200 * rad, 36 * rad];
const STRAFE_SPEED: [number, number] = [8, 60];
// 短い道のり（cm）では、向きを変えずに横や後ろへ数歩動く
const SIDESTEP_CM: [number, number] = [150, 300];
// 着く手前で、行く先の絵から外れてよい角度と、見始める・見ている残りの距離（cm）
const GOAL_WITHIN = 13 * rad;
const GOAL_CM: [number, number] = [430, 240];
// 歩き出した（行く先を変えた）直後は、まだ向き直りきれないので急がせない（秒）
const GOAL_AFTER_S: [number, number] = [2, 5];
// 回る速さの上限
const MAX_RATE = 56 * rad;
// 重み: 躍度、横歩き、絵を見る、行きつ戻りつ、回る速さ
const W = {
  jerk: 1,
  accel: 0.6,
  strafe: 2200,
  goal: 3000,
  back: 900,
  // 速く歩いている間、進む向きの方を見る（弱く）
  follow: 14,
  rate: 4000,
};

export type YawPlan = {
  cost: number;
  // 一番速く回る所の速さと、一番急な変わり方
  peakRate: number;
  peakAccel: number;
  at(t: number): { yaw: number; rate: number; accel: number };
};

export type YawInput = {
  // 道のり（cm）
  length: number;
  duration: number;
  // 今の向き・回る速さ・その変わり方と、着いたときの向き
  yaw: number;
  rate: number;
  accel: number;
  end: number;
  // 時刻ごとの、進む向き・速さ・絵の方向・残りの距離
  sample(t: number): {
    heading: number;
    speed: number;
    bearing: number;
    left: number;
  };
};

// 回り方（何周分ずらして回り、着くか）
export type Winding = [number, number];

// 進む向きを何周分ずらして追うか（右回り・左回り）を試し、一番楽な動きを選ぶ。
// winding: 回り方が分かっているときに渡すと、それだけを計算する
export function planYaw(
  input: YawInput,
  winding?: Winding,
): YawPlan & { winding: Winding } {
  const list: Winding[] = winding
    ? [winding]
    : [-1, 0, 1].flatMap((a) => [-1, 0, 1].map((b): Winding => [a, b]));
  let best: (YawPlan & { winding: Winding }) | null = null;
  for (const w of list) {
    const plan = solveYaw(input, w[0] * 2 * Math.PI, w[1] * 2 * Math.PI);
    if (plan && (!best || plan.cost < best.cost))
      best = { ...plan, winding: w };
  }
  if (best) return best;
  // 行く先の向きが変わって、その回り方が使えなくなった
  if (winding) return planYaw(input);
  throw new Error("頭の向きを決められません");
}

// 3 次 B スプラインの制御点を未知数にして、罰の和（2 次式と、外れた分だけの 2 次式）を最小にする
function solveYaw(
  input: YawInput,
  turn: number,
  extra: number,
): YawPlan | null {
  const { duration, yaw, rate, accel, sample } = input;
  const n = Math.max(8, Math.round(duration / KNOT_S));
  const h = duration / n;
  // 進む向きを、今の向きに近い側から途切れなくつなぐ
  const heading: number[] = [];
  const bearing: number[] = [];
  const strafe: number[] = [];
  const goalWeight: number[] = [];
  const pull: number[] = [];
  let previous = yaw;
  for (let i = 0; i <= n; i++) {
    const s = sample(i * h);
    previous += wrapAngle(s.heading - previous);
    heading.push(previous + turn);
    const k =
      smoothstep(...STRAFE_SPEED, s.speed) *
      smoothstep(...SIDESTEP_CM, input.length);
    strafe.push(STRAFE[0] + (STRAFE[1] - STRAFE[0]) * k);
    pull.push(k * smoothstep(GOAL_CM[1], GOAL_CM[0], s.left));
    goalWeight.push(
      (1 - smoothstep(GOAL_CM[1], GOAL_CM[0], s.left)) *
        smoothstep(...GOAL_AFTER_S, i * h),
    );
    bearing.push(s.bearing);
  }
  const end = heading[n] + wrapAngle(input.end - heading[n]) + extra;
  // 着いたときに、進む向きから半周を大きく超えて外れる回り方は試さない
  if (Math.abs(end - heading[n]) > STRAFE[0]) return null;
  for (let i = 0; i <= n; i++) bearing[i] = end + wrapAngle(bearing[i] - end);
  const side = Math.sign(end - yaw);
  // 着く向きが始めの向きに近いとき（同じ壁の絵へ）は、進む向きへ回ってから戻るのが自然なので、逆戻りを咎めない
  const oneWay = smoothstep(20 * rad, 60 * rad, Math.abs(end - yaw));

  // 制御点 c[0..n+2]。時刻 i·h の値は (c[i] + 4c[i+1] + c[i+2]) / 6。始めの 3 つと終わりの 3 つは決まっている
  const m = n + 3;
  const c = new Float64Array(m);
  const mid = yaw - (accel * h * h) / 6;
  c[0] = mid - rate * h + (accel * h * h) / 2;
  c[1] = mid;
  c[2] = mid + rate * h + (accel * h * h) / 2;
  for (let i = 3; i < m; i++)
    c[i] = c[2] + ((end - c[2]) * (i - 2)) / (m - 1 - 4);
  c[m - 1] = c[m - 2] = c[m - 3] = end;
  const free = m - 6;
  const BAND = 3;
  let cost = 0;
  if (free > 0) {
    let last = "";
    for (let iteration = 0; iteration < 40; iteration++) {
      const A = new Float64Array(free * (BAND + 1));
      const b = new Float64Array(free);
      cost = 0;
      // 1 つの項: 係数 a（c[at] から順に）との積和が target に近いほど小さい
      const add = (at: number, a: number[], target: number, w: number) => {
        let value = -target;
        for (let j = 0; j < a.length; j++) value += a[j] * c[at + j];
        cost += w * value * value;
        for (let j = 0; j < a.length; j++) {
          const p = at + j - 3;
          if (p < 0 || p >= free) continue;
          b[p] -= w * a[j] * value;
          for (let k = 0; k <= j; k++) {
            const q = at + k - 3;
            if (q >= 0) A[p * (BAND + 1) + (p - q)] += w * a[j] * a[k];
          }
        }
      };
      let active = "";
      for (let i = 0; i + 3 < m; i++)
        add(i, [-1, 3, -3, 1], 0, (W.jerk * h) / h ** 6);
      for (let i = 0; i + 2 < m; i++)
        add(i, [1, -2, 1], 0, (W.accel * h) / h ** 4);
      const mean = [1 / 6, 4 / 6, 1 / 6];
      const bound = (
        at: number,
        a: number[],
        low: number,
        high: number,
        w: number,
      ) => {
        let value = 0;
        for (let j = 0; j < a.length; j++) value += a[j] * c[at + j];
        if (value < low) add(at, a, low, w);
        else if (value > high) add(at, a, high, w);
        active += value < low ? "<" : value > high ? ">" : ".";
      };
      for (let i = 1; i < n; i++) {
        if (pull[i] > 0) add(i, mean, heading[i], W.follow * h * pull[i]);
        bound(
          i,
          mean,
          heading[i] - strafe[i],
          heading[i] + strafe[i],
          W.strafe * h,
        );
        if (goalWeight[i] > 0)
          bound(
            i,
            mean,
            bearing[i] - GOAL_WITHIN,
            bearing[i] + GOAL_WITHIN,
            W.goal * h * goalWeight[i],
          );
      }
      const slope = [-1 / h, 1 / h];
      for (let i = 2; i + 1 < m; i++) {
        bound(i, slope, -MAX_RATE, MAX_RATE, W.rate * h);
        bound(
          i,
          slope,
          side > 0 ? 0 : Number.NEGATIVE_INFINITY,
          side < 0 ? 0 : Number.POSITIVE_INFINITY,
          W.back * h * oneWay,
        );
      }
      const step = solveBand(A, b, free, BAND);
      for (let i = 0; i < free; i++) c[i + 3] += step[i];
      if (active === last) break;
      last = active;
    }
  }
  let peakRate = 0;
  let peakAccel = 0;
  for (let i = 0; i + 2 < m; i++) {
    peakRate = Math.max(peakRate, Math.abs(c[i + 2] - c[i]) / (2 * h));
    peakAccel = Math.max(
      peakAccel,
      Math.abs(c[i] - 2 * c[i + 1] + c[i + 2]) / (h * h),
    );
  }
  return {
    cost,
    peakRate,
    peakAccel,
    at: (t) => {
      const x = Math.min(Math.max(t / h, 0), n - 1e-9);
      const i = Math.floor(x);
      const u = x - i;
      const [p, q, r, s] = [c[i], c[i + 1], c[i + 2], c[i + 3] ?? end];
      const u2 = u * u;
      const u3 = u2 * u;
      return {
        yaw:
          ((1 - u) ** 3 * p +
            (3 * u3 - 6 * u2 + 4) * q +
            (-3 * u3 + 3 * u2 + 3 * u + 1) * r +
            u3 * s) /
          6,
        rate:
          (-((1 - u) ** 2) * p +
            (3 * u2 - 4 * u) * q +
            (-3 * u2 + 2 * u + 1) * r +
            u2 * s) /
          (2 * h),
        accel:
          ((1 - u) * p + (3 * u - 2) * q + (1 - 3 * u) * r + u * s) / (h * h),
      };
    },
  };
}

// 帯の幅だけ値のある対称な連立方程式（コレスキー分解）。a は行ごとに、対角から左へ BAND 個
function solveBand(
  a: Float64Array,
  b: Float64Array,
  n: number,
  band: number,
): Float64Array {
  const w = band + 1;
  const x = Float64Array.from(b);
  for (let i = 0; i < n; i++) {
    for (let j = Math.max(0, i - band); j <= i; j++) {
      let sum = a[i * w + (i - j)];
      for (let k = Math.max(0, i - band, j - band); k < j; k++)
        sum -= a[i * w + (i - k)] * a[j * w + (j - k)];
      a[i * w + (i - j)] = i === j ? Math.sqrt(sum) : sum / a[j * w];
    }
  }
  for (let i = 0; i < n; i++) {
    for (let k = Math.max(0, i - band); k < i; k++)
      x[i] -= a[i * w + (i - k)] * x[k];
    x[i] /= a[i * w];
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let k = i + 1; k <= Math.min(n - 1, i + band); k++)
      x[i] -= a[k * w + (k - i)] * x[k];
    x[i] /= a[i * w];
  }
  return x;
}

// 今の速度と加速を消していく動き: 時刻 t の位置のずれと速度（x か z の 1 成分）
export function coast(v0: number, a0: number, t: number) {
  const u = Math.min(1, t / COAST_S);
  const T = COAST_S;
  // 加速は a0·t·(1 − u)³ の速度で消す
  return {
    d:
      v0 * T * (u - smootherArea(u)) +
      a0 * T * T * (u * u * (1 / 2 - u + (3 / 4) * u * u - (u * u * u) / 5)),
    v: v0 * (1 - smoother(u)) + a0 * T * u * (1 - u) ** 3,
    a:
      -v0 * ((30 * u * u * (1 - u) ** 2) / T) +
      a0 * ((1 - u) ** 3 - 3 * u * (1 - u) ** 2),
  };
}
