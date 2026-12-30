import {
  BACK_WALL_Z,
  DOORWAY,
  ROOM,
  WALL_THICKNESS_CM,
} from "@/lib/galleryRoom";
import {
  NEAR_SILL_Z,
  NEXT_ROOM,
  NEXT_ROOM_START_Z,
  TURN_CENTER_Z,
} from "@/lib/nextRoom";
import type { PlacedHanging } from "@/lib/roomLayout";
import { smoothstep, wrapAngle } from "./motion";

// 歩く人の目が、いまどこを見ていて、そこまで何 cm あるか。ピントはこの距離に合わせる。
//
// ピントの点を「次に見る物」として別に決めると、頭がまだ向いていない間、画面の中のどこにも合わない時間ができる
// （2026-12-30 に不合格）。視線の先には必ず壁か、出入り口の向こうの壁があるので、そこまでの距離に合わせれば、
// 見ている先はいつも鮮明になる

// 目は、頭より先に行く先へ向く。その角度の上限（ラジアン）
const EYE_LEAD = (14 * Math.PI) / 180;
// ピント合わせの速さ（1 秒あたり。目の合焦は約 0.4 秒で済む）
export const FOCUS_RATE = 11;
// 合焦面から離れて最もぼけるまでの距離（cm）。
// 遠くを見ているときは、同じ 1m の違いでもぼけ方が小さい（目もレンズも同じ）ので、合焦する距離に合わせて広げる
const BLUR_RANGE_CM = 250;
const RANGE_GROWTH = 1.1;
// 見ている所は、ピント合わせが追いつくまでの間も、最もぼける距離の 1/5 より手前に置く
const SHARP_MARGIN = 5;

// 視線の周りのぼけ: 同じ壁に並ぶ、見ていない絵を柔らかくする。鮮明な広さの何倍の所で最も強くなるかと、
// 強さの上限（最もぼける距離に対する割合）。強くすると、画面が丸く切り抜かれて見える
export const AROUND_REACH = 3.4;
export const AROUND_MOST = 0.32;

// 合焦する距離 focus（cm）のとき、最もぼけるまでの距離。sharp: 鮮明に見せる奥行き（手前と奥、cm）
export function blurRange(focus: number, sharp: [number, number]): number {
  const gap = Math.max(...sharp.map((d) => Math.abs(d - focus)));
  return Math.max(
    BLUR_RANGE_CM * Math.max(1, (focus / BLUR_RANGE_CM) ** RANGE_GROWTH),
    gap * SHARP_MARGIN,
  );
}

// 壁の絵の位置と、絵の面の向き（部屋の座標、隣の部屋を回していないとき）
export type Sight = { x: number; z: number; yaw: number };

export const sightsOf = (placed: PlacedHanging[]): Sight[] =>
  placed.map(({ frameBack, yaw }) => ({
    x: frameBack[0],
    z: frameBack[2],
    yaw,
  }));

// 絵 sight の、目の位置からの距離（cm）と、視線からの角度（ラジアン）。別の部屋の絵と、裏や真横から見る絵は null
export function sightFrom(
  sight: Sight,
  x: number,
  z: number,
  yaw: number,
  roomTurned: boolean,
): { distance: number; angle: number } | null {
  const inNext = sight.z > NEAR_SILL_Z;
  if (inNext !== z > NEAR_SILL_Z) return null;
  const turned = inNext && roomTurned;
  const dx = (turned ? -sight.x : sight.x) - x;
  const dz = (turned ? 2 * TURN_CENTER_Z - sight.z : sight.z) - z;
  const distance = Math.hypot(dx, dz);
  const facing = sight.yaw + (turned ? Math.PI : 0);
  if (-(dx * Math.sin(facing) + dz * Math.cos(facing)) < 0.2 * distance)
    return null;
  return {
    distance,
    angle: Math.abs(wrapAngle(Math.atan2(dx, dz) - yaw)),
  };
}

// 視線の近くにある絵は、当たっている壁と一緒に鮮明に見せる（壁紙だけが鮮明な瞬間を作らない）。
// 視線からこの角度（ラジアン）の内なら絵の所まで、外へ離れるにつれて壁の距離へ戻す。
// 一番近い 1 枚だけを選ぶと、選ぶ絵が替わる間、どの絵も鮮明でなくなる
const NOTICE: [number, number] = [(34 * Math.PI) / 180, (52 * Math.PI) / 180];
// 視線の周りで鮮明に見える広さ（視線からの角度、ラジアン）。視線が絵と絵の間に落ちたときは、一番近い絵へ
// 届くように、その絵までの角度のこの割合まで広げる
export const CLEAR_ANGLE = (11 * Math.PI) / 180;
const CLEAR_MOST = (20 * Math.PI) / 180;
const CLEAR_TO_PICTURE = 0.65;
// 鮮明に見せる奥行きの、手前と奥の距離の逆数と、鮮明に見える広さ。wall: 当たっている壁までの距離の逆数
export function noticed(
  sights: Sight[],
  x: number,
  z: number,
  yaw: number,
  roomTurned: boolean,
  wall: number,
): { near: number; far: number; clear: number } {
  let nearest = 0;
  let near = wall;
  let far = wall;
  for (const sight of sights) {
    const seen = sightFrom(sight, x, z, yaw, roomTurned);
    if (!seen) continue;
    nearest = nearest === 0 ? seen.angle : Math.min(nearest, seen.angle);
    const weight = 1 - smoothstep(...NOTICE, seen.angle);
    // ぼけは画面の奥行きで決まるので、視線の向きに測った距離にする
    const depth = Math.max(30, seen.distance * Math.cos(seen.angle));
    const at = wall + (1 / depth - wall) * weight;
    near = Math.max(near, at);
    far = Math.min(far, at);
  }
  // 近くに絵が無ければ、広げない
  const reach =
    CLEAR_TO_PICTURE * nearest * (1 - smoothstep(...NOTICE, nearest));
  return {
    near,
    far,
    clear: Math.min(CLEAR_MOST, Math.max(CLEAR_ANGLE, reach)),
  };
}

type Box = { halfWidth: number; z0: number; z1: number };
const GALLERY: Box = {
  halfWidth: ROOM.width / 2,
  z0: BACK_WALL_Z,
  z1: NEAR_SILL_Z - WALL_THICKNESS_CM / 2,
};
const NEXT: Box = {
  halfWidth: NEXT_ROOM.width / 2,
  z0: NEXT_ROOM_START_Z,
  z1: NEXT_ROOM_START_Z + NEXT_ROOM.depth,
};
const OPEN = DOORWAY.width / 2;

// 目の位置 (x, z) から向き yaw に見たとき、最初に当たる壁までの距離（cm、部屋の座標）。
// through: これから敷居をくぐるか。通り過ぎるだけの出入り口は壁として扱い、向こうの部屋へピントが飛んで戻るのを防ぐ
export function wallDistance(
  x: number,
  z: number,
  yaw: number,
  through: boolean,
): number {
  const dx = Math.sin(yaw);
  const dz = Math.cos(yaw);
  const hit = (box: Box) => {
    const side =
      Math.abs(dx) < 1e-6
        ? Number.POSITIVE_INFINITY
        : ((dx > 0 ? box.halfWidth : -box.halfWidth) - x) / dx;
    const end =
      Math.abs(dz) < 1e-6
        ? Number.POSITIVE_INFINITY
        : ((dz > 0 ? box.z1 : box.z0) - z) / dz;
    return { distance: Math.max(0, Math.min(side, end)), end: end < side };
  };
  // 敷居の厚みの中では、向いている側の部屋の壁まで
  if (Math.abs(z - NEAR_SILL_Z) <= WALL_THICKNESS_CM / 2)
    return hit(dz > 0 ? NEXT : GALLERY).distance;
  const inside = z > NEAR_SILL_Z;
  const { distance, end } = hit(inside ? NEXT : GALLERY);
  // 出入り口のある壁に当たり、壁の厚みの分だけ、手前の面と奥の面の両方で開口の中を通るか
  if (through && end && dz > 0 !== inside) {
    const near = x + dx * distance;
    const far = near + (dx * WALL_THICKNESS_CM) / Math.abs(dz);
    if (Math.abs(near) < OPEN && Math.abs(far) < OPEN)
      return hit(inside ? GALLERY : NEXT).distance;
  }
  return distance;
}

// 頭の向き yaw と、見たい向き want から、目の向き
export function eyeYaw(yaw: number, want: number): number {
  const lead = wrapAngle(want - yaw);
  return yaw + EYE_LEAD * Math.tanh(lead / EYE_LEAD);
}
