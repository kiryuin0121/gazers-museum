import type { EyeGeometry } from "@/lib/paintings";

// まぶたの線の計算（three に依存しない部分）。表示（lib/eyeLids.ts）と、来館者の絵の目の層を作る Worker
// （lib/portrait/eyeLayers.ts）で共用する

export type Point = number[];

export function bezier(p0: Point, p1: Point, p2: Point, p3: Point, n = 400) {
  const points: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const a = (1 - t) ** 3;
    const b = 3 * (1 - t) ** 2 * t;
    const c = 3 * (1 - t) * t ** 2;
    const d = t ** 3;
    points.push([
      a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
      a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
    ]);
  }
  return points;
}

// 曲線を列ごとの y にする（曲線の x の範囲の外は null）
export function columnProfile(
  lids: NonNullable<EyeGeometry["lids"]>,
  name: "upper" | "lower" | "closed",
  width: number,
) {
  const [a, b] = lids.corners;
  const [c1, c2] = lids[name];
  const curve = bezier(a, c1, c2, b).sort((p, q) => p[0] - q[0]);
  const out: (number | null)[] = new Array(width).fill(null);
  let k = 0;
  for (let x = 0; x < width; x++) {
    if (x < curve[0][0] || x > curve[curve.length - 1][0]) continue;
    while (k < curve.length - 2 && curve[k + 1][0] < x) k++;
    const [x0, y0] = curve[k];
    const [x1, y1] = curve[k + 1];
    const t = x1 > x0 ? (x - x0) / (x1 - x0) : 0;
    out[x] = y0 + (y1 - y0) * t;
  }
  return out;
}

// 目の左右の端（目頭と目尻の x）。この範囲の外では、その目のまぶたと虹彩を効かせない
export function eyeXRange(eye: EyeGeometry): [number, number] {
  if (!eye.lids) {
    return [
      eye.opening.x - eye.opening.radiusX,
      eye.opening.x + eye.opening.radiusX,
    ];
  }
  const [a, b] = eye.lids.corners;
  return [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
}

// 上まぶたを閉じきるまでに下ろす量（px）。開いた線と閉じた線の差の最大
export function maxLidDrop(eye: EyeGeometry, width: number): number {
  if (!eye.lids) return 0;
  const upper = columnProfile(eye.lids, "upper", width);
  const closed = columnProfile(eye.lids, "closed", width);
  let drop = 0;
  for (let x = 0; x < width; x++) {
    const u = upper[x];
    const c = closed[x];
    if (u !== null && c !== null) drop = Math.max(drop, c - u);
  }
  return drop;
}
