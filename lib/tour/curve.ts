import { wrapAngle } from "./motion";

// 人が歩いて曲がっていく線。今の体の向きから踏み出し、進みながら少しずつ向きを変え、行く先へ曲がり込んで着く。
//
// 目的地を直線で結んで角をならすと、線が 1 歩目から行く先を向くので、体が先に回り終えてから進む動きになる
// （2026-12-30 に不合格）。ここでは線を点の並びではなく「進む向きの変わり方」で表し、
// 曲がりの強さと、その変わり方が小さい線を選ぶ。急に曲がり始める所も、まっすぐに切り替わる所も出来ない

export type P = { x: number; z: number };

type CurveRequest = {
  start: P;
  // 踏み出す向きと、そこからどれだけ外れてよいか（ラジアン）
  startYaw: number;
  startSlack: number;
  // 始めの曲がりの強さ（1/cm。歩いている途中で引き直すときだけ）
  startBend: number | null;
  // 大きく振り返るときに回る側（1 か -1）
  side: number;
  // 途中で必ず通る所（敷居）
  gates: P[];
  goal: P;
  // 着くときに向いていたい向きと、外れてよい幅（ラジアン）
  endYaw: number;
  endSlack: number;
  // 沿って歩きたい折れ線（始めと終わりを含む）と、沿う強さ（0 で気にしない）
  guide: P[];
  follow: number;
  // 点 p が、壁や柱に近すぎる分（cm。0 以下なら離れている）
  tooClose: (x: number, z: number) => number;
};

export type Curve = {
  // 小さいほど無理のない線（右回りと左回りを比べるのに使う）
  cost: number;
  length: number;
  // 等間隔の点と、そこでの進む向き（途切れずに続く角度）
  points: P[];
  yaw: number[];
  // 途中で通る所の、始めからの割合
  gates: number[];
};

// 点の間隔と、向きの節の間隔（cm）
const SAMPLE_CM = 9;
const KNOT_CM = 85;
// 自然に曲がる大きさ（cm）。まっすぐ行けば短くなる分と、曲がりのきつさとの釣り合いを決める
const EASY_BEND_CM = 115;
// 曲がり方の変わりにくさ（cm）
const EASE_CM = 70;
// 敷居の真ん中から外れてよい幅と、着く位置のずれ（cm）
const GATE_SLACK: P = { x: 22, z: 2 };
const END_SLACK_CM = 0.5;
// 歩きながら引き直すとき、始めの曲がりの強さを守る重み（cm）
const START_BEND_CM = 260;
const MAX_ROUNDS = 60;

// 節 k から 4 つ分の重み
type Weights = { k: number; w: [number, number, number, number] };

const heading = (a: P, b: P) => Math.atan2(b.x - a.x, b.z - a.z);
const distance = (a: P, b: P) => Math.hypot(b.x - a.x, b.z - a.z);

// 折れ線の上の、始めから割合 t の点
function alongLine(line: P[], t: number): P {
  const lengths = [0];
  for (let i = 1; i < line.length; i++)
    lengths.push(lengths[i - 1] + distance(line[i - 1], line[i]));
  const at = t * lengths[lengths.length - 1];
  let i = 1;
  while (i < line.length - 1 && lengths[i] < at) i++;
  const span = lengths[i] - lengths[i - 1] || 1;
  const k = (at - lengths[i - 1]) / span;
  return {
    x: line[i - 1].x + (line[i].x - line[i - 1].x) * k,
    z: line[i - 1].z + (line[i].z - line[i - 1].z) * k,
  };
}

// 一様な 3 次の B スプラインの重み（u は節の間の位置、0〜1）
function basis(u: number): [number, number, number, number] {
  const v = 1 - u;
  return [
    (v * v * v) / 6,
    (3 * u ** 3 - 6 * u ** 2 + 4) / 6,
    (-3 * u ** 3 + 3 * u ** 2 + 3 * u + 1) / 6,
    u ** 3 / 6,
  ];
}

export function solveCurve(request: CurveRequest): Curve {
  const { start, gates, goal, guide } = request;
  let span = 0;
  for (let i = 1; i < guide.length; i++)
    span += distance(guide[i - 1], guide[i]);
  span = Math.max(span, 30);
  const pieces = Math.max(3, Math.min(24, Math.round(span / KNOT_CM)));
  const knots = pieces + 3;
  const count = Math.max(24, Math.round(span / SAMPLE_CM));

  // 各点の重みは変わらないので、先に求めておく（区間の真ん中で向きを読み、両端で曲がりを見る）
  const weightsAt = (t: number): Weights => {
    const x = Math.min(pieces - 1e-9, t * pieces);
    const k = Math.floor(x);
    return { k, w: basis(x - k) };
  };
  const mids = Array.from({ length: count }, (_, i) =>
    weightsAt((i + 0.5) / count),
  );
  const ends = Array.from({ length: count + 1 }, (_, i) =>
    weightsAt(i / count),
  );
  const read = (v: number[], r: Weights) =>
    v[r.k] * r.w[0] +
    v[r.k + 1] * r.w[1] +
    v[r.k + 2] * r.w[2] +
    v[r.k + 3] * r.w[3];

  // 始めの当て: 沿う線の向きを、踏み出す向きから途切れずにたどる
  const first: number[] = [];
  let last = request.startYaw;
  let begun = false;
  for (let k = 0; k < knots; k++) {
    const t = Math.min(1, Math.max(0, (k - 1) / pieces));
    if (t > 0) {
      const a = alongLine(guide, Math.max(0, t - 0.12));
      const b = alongLine(guide, Math.min(1, t + 0.12));
      let turn = wrapAngle(heading(a, b) - last);
      if (!begun && Math.abs(turn) > Math.PI / 2 && turn * request.side < 0)
        turn += request.side * 2 * Math.PI;
      begun = true;
      last += turn;
    }
    first.push(last);
  }
  const endYaw = last + wrapAngle(request.endYaw - last);

  // 未知数: 向きの節の値、長さ（span に対する比）、敷居を通る割合
  const x: number[] = [...first, 1];
  for (const gate of gates) {
    let best = 0.5;
    let near = Number.POSITIVE_INFINITY;
    for (let i = 1; i < 40; i++) {
      const d = distance(alongLine(guide, i / 40), gate);
      if (d < near) {
        near = d;
        best = i / 40;
      }
    }
    x.push(best);
  }

  const guides = Array.from({ length: count + 1 }, (_, i) =>
    alongLine(guide, i / count),
  );
  const n = x.length;
  const px = new Float64Array(count + 1);
  const pz = new Float64Array(count + 1);
  // 点の位置の、未知数ごとの変わり方
  const dx = new Float64Array((count + 1) * n);
  const dz = new Float64Array((count + 1) * n);
  const row = new Float64Array(n);
  const normal = new Float64Array(n * n);
  const slope = new Float64Array(n);

  // 残りの二乗和。derive が true なら、正規方程式（normal と slope）も作る
  const evaluate = (v: number[], derive: boolean): number => {
    const h = (v[knots] * span) / count;
    px[0] = start.x;
    pz[0] = start.z;
    for (let i = 0; i < count; i++) {
      const { k, w } = mids[i];
      const yaw = read(v, mids[i]);
      const sin = Math.sin(yaw);
      const cos = Math.cos(yaw);
      px[i + 1] = px[i] + sin * h;
      pz[i + 1] = pz[i] + cos * h;
      if (!derive) continue;
      const from = i * n;
      const to = from + n;
      for (let j = 0; j < n; j++) {
        dx[to + j] = dx[from + j];
        dz[to + j] = dz[from + j];
      }
      for (let j = 0; j < 4; j++) {
        dx[to + k + j] += cos * h * w[j];
        dz[to + k + j] -= sin * h * w[j];
      }
      dx[to + knots] += (sin * span) / count;
      dz[to + knots] += (cos * span) / count;
    }
    if (derive) {
      normal.fill(0);
      slope.fill(0);
    }
    let cost = 0;
    const add = (value: number) => {
      cost += value * value;
      if (!derive) return;
      for (let a = 0; a < n; a++) {
        const g = row[a];
        if (g === 0) continue;
        slope[a] += g * value;
        for (let b = 0; b <= a; b++) normal[a * n + b] += g * row[b];
      }
      row.fill(0);
    };
    const yawRow = (r: Weights, scale: number) => {
      if (derive) for (let j = 0; j < 4; j++) row[r.k + j] += r.w[j] * scale;
    };
    const pointRow = (i: number, gx: number, gz: number) => {
      if (derive)
        for (let j = 0; j < n; j++)
          row[j] += dx[i * n + j] * gx + dz[i * n + j] * gz;
    };

    pointRow(count, 1 / END_SLACK_CM, 0);
    add((px[count] - goal.x) / END_SLACK_CM);
    pointRow(count, 0, 1 / END_SLACK_CM);
    add((pz[count] - goal.z) / END_SLACK_CM);
    yawRow(ends[0], 1 / request.startSlack);
    add((read(v, ends[0]) - request.startYaw) / request.startSlack);
    yawRow(ends[count], 1 / request.endSlack);
    add((read(v, ends[count]) - endYaw) / request.endSlack);
    gates.forEach((gate, j) => {
      const at = Math.min(1, Math.max(0, v[knots + 1 + j])) * count;
      const i = Math.min(count - 1, Math.floor(at));
      const k = at - i;
      const sx = px[i + 1] - px[i];
      const sz = pz[i + 1] - pz[i];
      pointRow(i, (1 - k) / GATE_SLACK.x, 0);
      pointRow(i + 1, k / GATE_SLACK.x, 0);
      if (derive) row[knots + 1 + j] = (sx * count) / GATE_SLACK.x;
      add((px[i] + sx * k - gate.x) / GATE_SLACK.x);
      pointRow(i, 0, (1 - k) / GATE_SLACK.z);
      pointRow(i + 1, 0, k / GATE_SLACK.z);
      if (derive) row[knots + 1 + j] = (sz * count) / GATE_SLACK.z;
      add((pz[i] + sz * k - gate.z) / GATE_SLACK.z);
    });
    // 長さ。二乗すると、長さそのものに比例する
    const long = Math.sqrt((v[knots] * span) / EASY_BEND_CM);
    if (derive) row[knots] = long / 2 / v[knots];
    add(long);

    // 曲がりの強さと、その変わり方。長さで割る分の変わり方は小さいので、向きの節についてだけ見る
    const root = Math.sqrt(h * EASY_BEND_CM);
    let bend = 0;
    for (let i = 0; i < count; i++) {
      const next = (read(v, ends[i + 1]) - read(v, ends[i])) / h;
      yawRow(ends[i + 1], root / h);
      yawRow(ends[i], -root / h);
      add(next * root);
      if (i > 0) {
        const k = (EASE_CM * root) / (h * h);
        yawRow(ends[i + 1], k);
        yawRow(ends[i], -2 * k);
        yawRow(ends[i - 1], k);
        add(((next - bend) / h) * EASE_CM * root);
      } else if (request.startBend !== null) {
        yawRow(ends[1], START_BEND_CM / h);
        yawRow(ends[0], -START_BEND_CM / h);
        add((next - request.startBend) * START_BEND_CM);
      }
      bend = next;
    }
    const pull = (request.follow * Math.sqrt(h / EASY_BEND_CM)) / 100;
    const push = 0.12 * Math.sqrt(h / 10);
    for (let i = 1; i < count; i++) {
      if (pull > 0) {
        pointRow(i, pull, 0);
        add((px[i] - guides[i].x) * pull);
        pointRow(i, 0, pull);
        add((pz[i] - guides[i].z) * pull);
      }
      const close = request.tooClose(px[i], pz[i]);
      if (close <= 0) continue;
      if (derive)
        pointRow(
          i,
          (request.tooClose(px[i] + 0.1, pz[i]) - close) * 10 * push,
          (request.tooClose(px[i], pz[i] + 0.1) - close) * 10 * push,
        );
      add(close * push);
    }
    return cost;
  };

  // 非線形の最小二乗法（Levenberg–Marquardt）
  let damping = 1e-3;
  let cost = evaluate(x, true);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    let gain = 0;
    for (let attempt = 0; attempt < 7 && gain === 0; attempt++) {
      const step = solveLinear(normal, slope, damping);
      const v = x.map((value, i) => value - step[i]);
      if (v[knots] > 0.3 && v[knots] < 4) {
        const next = evaluate(v, false);
        if (next < cost) {
          gain = cost - next;
          for (let i = 0; i < n; i++) x[i] = v[i];
          damping = Math.max(1e-9, damping / 5);
          break;
        }
      }
      damping *= 6;
    }
    if (gain < 1e-4 * cost) break;
    cost = evaluate(x, true);
  }

  cost = evaluate(x, false);
  const points = Array.from(px, (value, i) => ({ x: value, z: pz[i] }));
  // 計算に残ったわずかなずれを、終わりの点にぴったり合わせる
  const ex = goal.x - px[count];
  const ez = goal.z - pz[count];
  points.forEach((p, i) => {
    const k = (i / count) ** 3;
    p.x += ex * k;
    p.z += ez * k;
  });
  return {
    cost,
    length: x[knots] * span,
    points,
    yaw: ends.map((e) => read(x, e)),
    gates: gates.map((_, j) => Math.min(1, Math.max(0, x[knots + 1 + j]))),
  };
}

// 対称な連立一次方程式（コレスキー分解）。a は下半分だけを使い、対角に damping の割合を足す
function solveLinear(
  a: Float64Array,
  b: Float64Array,
  damping: number,
): Float64Array {
  const n = b.length;
  const l = new Float64Array(n * n);
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      let sum = a[i * n + j] * (i === j ? 1 + damping : 1);
      for (let k = 0; k < j; k++) sum -= l[i * n + k] * l[j * n + k];
      l[i * n + j] =
        i === j ? Math.sqrt(Math.max(sum, 1e-18)) : sum / l[j * n + j];
    }
  const out = new Float64Array(b);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < i; k++) out[i] -= l[i * n + k] * out[k];
    out[i] /= l[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let k = i + 1; k < n; k++) out[i] -= l[k * n + i] * out[k];
    out[i] /= l[i * n + i];
  }
  return out;
}
