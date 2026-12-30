import { Vector3 } from "three/webgpu";
import { mod, smoothstep, wrapAngle } from "./motion";
import type { TourPath } from "./path";

// 今いる所から行く先の作品の前までの、1 本のなめらかな線。歩き出すときと、途中で行く先を変えたときに引く。
// - 展示室の中: 一周の道筋（lib/tour/path.ts）を下敷きに、壁に沿って歩く
// - 敷居をまたぐ: 今いる所から敷居へ、敷居から行く先へ、まっすぐ向かう。間にある作品の前には寄らない
// 以前は、一周の道筋の上をいつも歩き、立っていた所とのずれを歩きながら溶かしていた。近くへ引き返すときに
// ずれを短い距離で溶かして急に速まり、敷居へは壁に沿ってふくらんでから向かっていた

// 点の間隔（cm）
const STEP_CM = 5;
// 立っていた所から道筋へ寄っていく距離（cm）: 最短と、離れている距離に対する倍率
const JOIN_MIN_CM = 180;
const JOIN_PER_OFFSET = 3.2;
// 線をならす回数。隣の点の平均へ半分寄せる操作を繰り返す（√(回数 ÷ 2) × 間隔 が、ならす幅の標準偏差）
const SMOOTH_ITERATIONS = 800;
// 展示室の中で、道筋から、行く先へのまっすぐな線へ寄せる割合
const CUT_ACROSS = 0.45;
// 敷居は真ん中を通る。線をならして片側へ寄った分を、前後のこの幅（cm）で戻す
const CENTERING_CM = 150;
// 曲がるときの横向きの加速の上限と、曲がりの手前で速さを落とす強さ（cm/s²）
const LATERAL_ACCEL = 74;
const SLOWING = 32;

export type Route = {
  // 線の長さ（cm）
  length: number;
  // またぐ敷居: 始めからの位置（cm）と、一周の道筋の上の弧長
  sills: { d: number; s: number }[];
  // 始めから d cm の所で、曲がりきれる速さの上限（cm/s）。先の急な曲がりの手前から下がる
  paceAt(d: number): number;
  // 始めから d cm の所。始めより前と、終わりより先は、まっすぐ延ばす。一周の道筋の上の位置（弧長）を返す
  at(d: number, point: Vector3, tangent?: Vector3): number;
};

export function planRoute(
  path: TourPath,
  // 今いる所（一続きの座標）と、そこに当たる弧長、行く先の弧長
  start: Vector3,
  from: number,
  target: number,
  // 区間ごとの、道筋からの横のずれ（cm）
  lateral: number[],
): Route {
  const { stopS, length } = path;
  const n = stopS.length;
  const direction = Math.sign(target - from) || 1;
  const reach = start.distanceTo(path.pointAt(target).setY(start.y));
  const count = Math.max(
    4,
    Math.ceil(Math.max(Math.abs(target - from), reach) / STEP_CM),
  );
  const s = (i: number) =>
    i === count ? target : from + ((target - from) * i) / count;

  const points: Vector3[] = [];
  // 間にある敷居の弧長（歩く順）
  const sillsAt: number[] = [];
  for (let at = from; ; ) {
    const next = at + direction * path.toSill(at, direction);
    if ((target - next) * direction <= 0) break;
    sillsAt.push(next);
    at = next + direction;
  }
  if (sillsAt.length > 0) {
    // 今いる所、敷居の真ん中、行く先を、まっすぐ結ぶ
    const stations = [from, ...sillsAt, target];
    const anchors = stations.map((at) => path.pointAt(at).setY(0));
    anchors[0].copy(start).setY(0);
    let k = 0;
    for (let i = 0; i <= count; i++) {
      const at = s(i);
      while (k < stations.length - 2 && (at - stations[k + 1]) * direction > 0)
        k++;
      const t = (at - stations[k]) / (stations[k + 1] - stations[k]);
      points.push(anchors[k].clone().lerp(anchors[k + 1], t));
    }
  } else {
    const tangent = new Vector3();
    const goal = path.pointAt(target);
    // 間に別の作品があるときは、その前を通るので寄せない
    const passing = stopS.some((base) => {
      const ahead = mod((base - from) * direction, length);
      return ahead > 1 && ahead < Math.abs(target - from) - 1;
    });
    const cut = passing ? 0 : CUT_ACROSS;
    const away = start.clone().sub(path.pointAt(from)).setY(0);
    // 道筋へ寄り終える所（全体に対する割合）
    const join = Math.min(
      1,
      Math.max(JOIN_MIN_CM, away.length() * JOIN_PER_OFFSET) /
        (count * STEP_CM),
    );
    for (let i = 0; i <= count; i++) {
      const at = s(i);
      // 区間（作品 k から次まで）の中の割合
      const local = mod(at - stopS[0], length) + stopS[0];
      let k = n - 1;
      for (let j = 0; j < n; j++) if (stopS[j] <= local) k = j;
      const span = (k + 1 < n ? stopS[k + 1] : stopS[0] + length) - stopS[k];
      const aside =
        lateral[k] *
        Math.sin((Math.PI * (local - stopS[k])) / span) *
        // 短い区間では、ずれも小さく
        Math.min(1, span / 500);
      const p = path.pointAt(at);
      path.tangentAt(at, tangent);
      p.x += tangent.z * aside;
      p.z -= tangent.x * aside;
      p.addScaledVector(away, 1 - smoothstep(0, join, i / count));
      // 壁に沿って角まで行かず、部屋を斜めに横切る
      const straight = start.clone().lerp(goal, i / count);
      p.lerp(straight, cut);
      points.push(p.setY(0));
    }
  }
  points[0].copy(start).setY(0);
  points[count].copy(path.pointAt(target)).setY(0);

  // 両端を止めたままならす
  let xs = points.map((p) => p.x);
  let zs = points.map((p) => p.z);
  const relax = (v: number[]) =>
    v.map((x, i) =>
      i === 0 || i === count ? x : x / 2 + (v[i - 1] + v[i + 1]) / 4,
    );
  for (let i = 0; i < SMOOTH_ITERATIONS; i++) {
    xs = relax(xs);
    zs = relax(zs);
  }
  // 敷居の真ん中へ戻す
  const sills = sillsAt.map((at) =>
    Math.min(
      count - 1,
      Math.max(1, Math.round(((at - from) / (target - from)) * count)),
    ),
  );
  for (const sill of sills) {
    const near = Math.min(sill, count - sill) * STEP_CM;
    // 敷居のすぐ前で線を引き直したときは、そのまま抜ける
    const off = xs[sill] * smoothstep(60, 170, near);
    // 両端では、ずらす量も傾きも 0（歩き出しや着くときに折れない）
    const width = Math.min(CENTERING_CM * 2, near);
    for (let i = 1; i < count; i++)
      xs[i] -= off * (1 - smoothstep(0, width, Math.abs(i - sill) * STEP_CM));
  }

  const lengths = [0];
  for (let i = 1; i <= count; i++)
    lengths.push(
      lengths[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]),
    );
  const total = lengths[count];
  // 折れ線の角が速さと向きに出ないように、点での向きを前後の点から求め、3 次の曲線でつなぐ
  const slope = (v: number[], i: number) => {
    const a = Math.max(0, i - 1);
    const b = Math.min(count, i + 1);
    return (v[b] - v[a]) / Math.max(1e-6, lengths[b] - lengths[a]);
  };
  // 曲がりの半径から決まる速さ。急な曲がりの手前から、落とせる速さで下げておく
  const pace = lengths.map((_, i) => {
    if (i === 0 || i === count) return Number.POSITIVE_INFINITY;
    const a = Math.atan2(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
    const b = Math.atan2(xs[i + 1] - xs[i], zs[i + 1] - zs[i]);
    const span = Math.max(1e-6, (lengths[i + 1] - lengths[i - 1]) / 2);
    const turn = Math.abs(wrapAngle(b - a)) / span;
    return Math.sqrt(LATERAL_ACCEL / Math.max(turn, 1e-6));
  });
  for (let i = count - 1; i >= 0; i--)
    pace[i] = Math.min(
      pace[i],
      Math.sqrt(pace[i + 1] ** 2 + 2 * SLOWING * (lengths[i + 1] - lengths[i])),
    );
  const indexAt = (q: number) => {
    let lo = 0;
    let hi = count;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (lengths[mid] <= q) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  return {
    length: total,
    paceAt: (d) => {
      const lo = indexAt(d);
      return Math.min(pace[lo], pace[lo + 1]);
    },
    sills: sills.map((i, k) => ({ d: lengths[i], s: sillsAt[k] })),
    at(d, point, heading) {
      const q = Math.min(total, Math.max(0, d));
      const lo = indexAt(q);
      const hi = lo + 1;
      const span = Math.max(1e-6, lengths[hi] - lengths[lo]);
      const u = Math.min(1, (q - lengths[lo]) / span);
      const u2 = u * u;
      const u3 = u2 * u;
      const curve = (v: number[]) => {
        const m0 = slope(v, lo) * span;
        const m1 = slope(v, hi) * span;
        return {
          value:
            (2 * u3 - 3 * u2 + 1) * v[lo] +
            (u3 - 2 * u2 + u) * m0 +
            (3 * u2 - 2 * u3) * v[hi] +
            (u3 - u2) * m1,
          rate:
            ((6 * u2 - 6 * u) * (v[lo] - v[hi]) +
              (3 * u2 - 4 * u + 1) * m0 +
              (3 * u2 - 2 * u) * m1) /
            span,
        };
      };
      const x = curve(xs);
      const z = curve(zs);
      const size = Math.hypot(x.rate, z.rate) || 1;
      // 進む向き（行く先へ向かう向き）
      const hx = x.rate / size;
      const hz = z.rate / size;
      point.set(x.value + hx * (d - q), 0, z.value + hz * (d - q));
      heading?.set(hx, 0, hz);
      return s(0) + ((s(count) - s(0)) * (lo + u)) / count;
    },
  };
}
