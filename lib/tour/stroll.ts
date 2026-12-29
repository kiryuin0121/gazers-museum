import { wrapAngle } from "./motion";
import type { Point } from "./plan";

// 絵から絵へ歩く人の寄り道の計画（2026-12-30）。描画に依存しない。
//
// 次の絵へ向き直ってまっすぐ歩くだけでは、絵を見て回る人に見えなかった。
// 見て回る人は、行く先を決めてから歩くのではなく、目に入った絵に引かれて歩く:
// - 見終えた絵から、目を残したまま下がる
// - 近くの絵が目に入り、そちらへ寄る。近くで足がゆるみ、少し見てから、また歩き出す
// - 目（頭）が先に次の絵を見つけ、体が後からついていく（歩行中の頭の向きは、曲がる前に行く先を向く。Hollands ら 2002）
// どの絵に引かれるかは、壁に掛かっている絵の位置から決める。毎回少し違う

// 目に入る絵（部屋の座標。隣の部屋が回っているときは、回した後の座標）
export type Sight = {
  id: string;
  center: { x: number; y: number; z: number };
  // 絵の表が向いている向き（ラジアン）
  facing: number;
  // 額縁の外形の高さ（cm）
  height: number;
};

// 途中で目を向ける絵
export type Glance = {
  sight: Sight;
  // 一番近くを通る点
  at: Point;
  // 近くを通ってから、目を離すまで（秒）
  dwell: number;
  // 近くでの速さ（普段の速さに対する割合）
  slow: number;
  // 遠くから目をやるだけの度合い（0〜1）
  far: number;
};

// 部屋の中で立てる範囲
export type Bounds = { minX: number; maxX: number; minZ: number; maxZ: number };

export type Leg = {
  from: Point;
  // 始めに見ている向きと、終わりに見る向き（ラジアン）
  yaw: number;
  to: Point;
  toYaw: number;
  bounds: Bounds;
  // 引かれやすい回り方（一周の向き。向きの角度が増える側が 1）
  side: number;
};

const rad = Math.PI / 180;
// 寄る絵までの距離: 額縁の高さに対する倍率（小さな絵ほど近くへ寄る）と、一番近い・遠い距離（cm）。
// この幅（cm）の中なら、寄りも離れもしない
const STAND_OFF = 2.3;
const STAND_OFF_CM: [number, number] = [135, 215];
const STAND_OFF_ROOM_CM = 35;
// まっすぐの道筋から離れてよい距離（cm）
const DETOUR_CM = 150;
// 絵を斜めから見てよい角度（ラジアン）
const OBLIQUE = 58 * rad;
// 絵の表が見えるとみなす、正面からの角度（ラジアン）。歩き出す所から見えない絵は、目に入らない
const IN_SIGHT = 80 * rad;
// 寄り道の深さ（近づく・離れる量に対する割合）
const DEPTHS = [1, 0.5, 0.1];
// 道筋の両端から、これだけ離れた所で寄る（cm）
const ENDS_CM: [number, number] = [105, 175];
// これより遠い絵には引かれない（cm）
const FARTHEST_CM = 520;
// 見たばかりの絵の、選ばれにくさ
const SEEN_COST = 0.9;
// 小さな絵の目に入りにくさ（この高さ（cm）より小さいほど、選ばれにくい）
const PLAIN_HEIGHT_CM = 100;
const SMALL_COST = 2;
// 選び方のばらつき（大きいほど、毎回違う絵に引かれる）
const CHANCE = 0.95;

// その絵をしっかり見るときに立つ距離（cm）
export const standOff = ({ height }: Sight) =>
  Math.min(STAND_OFF_CM[1], Math.max(STAND_OFF_CM[0], height * STAND_OFF));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const bearing = (from: Point, to: Point) =>
  Math.atan2(to.x - from.x, to.z - from.z);

// 頭が一方へ回っていく途中で見える絵ほど、自然に目に入る。回っていく範囲から外れる角度（ラジアン）
function outOfWay(leg: Leg, look: number): number {
  const total = wrapAngle(leg.toYaw - leg.yaw);
  const ends = [total];
  // ほぼ真後ろへ向き直るときは、どちらへ回ってもよい
  if (Math.abs(total) > 140 * rad)
    ends.push(total - Math.sign(total) * 2 * Math.PI);
  const near = (angle: number, to: number) => to + wrapAngle(angle - to);
  return Math.min(
    ...ends.map((end) => {
      const heading = near(bearing(leg.from, leg.to) - leg.yaw, end / 2);
      const low = Math.min(0, end, heading);
      const high = Math.max(0, end, heading);
      const angle = near(look - leg.yaw, (low + high) / 2);
      const against = ends.length > 1 && Math.sign(end) !== leg.side ? 0.25 : 0;
      return Math.max(0, low - angle, angle - high) + against;
    }),
  );
}

// from から to へ歩く間に引かれる絵を 1 枚選ぶ
export function findGlance(
  leg: Leg,
  sights: Sight[],
  rand: () => number,
  // 見たばかりの絵
  seen: string[],
): Omit<Glance, "dwell" | "slow" | "far"> | null {
  const { from, to, bounds } = leg;
  const length = distance(from, to);
  let best: { sight: Sight; at: Point; cost: number } | null = null;
  for (const sight of sights) {
    // 同じ絵の中では一番楽な寄り方を選び、絵どうしの間でだけ、ばらつかせる
    if (
      Math.abs(wrapAngle(bearing(sight.center, from) - sight.facing)) > IN_SIGHT
    )
      continue;
    const closest = standOff(sight);
    const whim = -Math.log(-Math.log(rand() * 0.998 + 0.001)) * CHANCE;
    for (const [share, depth] of [0.3, 0.4, 0.5, 0.6, 0.7].flatMap((s) =>
      DEPTHS.map((d) => [s, d]),
    )) {
      const base = {
        x: from.x + (to.x - from.x) * share,
        z: from.z + (to.z - from.z) * share,
      };
      const away = distance(base, sight.center);
      const off = Math.min(
        Math.max(away, closest),
        closest + STAND_OFF_ROOM_CM,
      );
      const move =
        (depth * Math.min(DETOUR_CM, Math.max(-DETOUR_CM, off - away))) / away;
      const at = {
        x: base.x + (base.x - sight.center.x) * move,
        z: base.z + (base.z - sight.center.z) * move,
      };
      if (
        at.x < bounds.minX ||
        at.x > bounds.maxX ||
        at.z < bounds.minZ ||
        at.z > bounds.maxZ
      )
        continue;
      const [first, second] = [distance(from, at), distance(at, to)];
      if (first < ENDS_CM[0] || second < ENDS_CM[1]) continue;
      const near = distance(at, sight.center);
      if (near > FARTHEST_CM) continue;
      const oblique = Math.abs(
        wrapAngle(bearing(sight.center, at) - sight.facing),
      );
      if (oblique > OBLIQUE) continue;
      const turn = Math.abs(wrapAngle(bearing(at, to) - bearing(from, at)));
      if (turn > 75 * rad) continue;
      const cost =
        3 * outOfWay(leg, bearing(at, sight.center)) +
        4 * ((first + second) / length - 1) +
        0.6 * oblique +
        0.5 * turn +
        (seen.includes(sight.id) ? SEEN_COST : 0) +
        SMALL_COST * Math.max(0, 1 - sight.height / PLAIN_HEIGHT_CM) +
        Math.max(0, near - closest - STAND_OFF_ROOM_CM) / 160 -
        whim;
      if (!best || cost < best.cost) best = { sight, at, cost };
    }
  }
  return best;
}
