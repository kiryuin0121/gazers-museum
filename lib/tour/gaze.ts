import {
  BACK_WALL_Z,
  DOORWAY,
  ROOM,
  WALL_THICKNESS_CM,
} from "@/lib/galleryRoom";
import {
  FAR_SILL_Z,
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
const RANGE_GROWTH = 1.5;
// 見ている所は、ピント合わせが追いつくまでの間も、最もぼける距離の 1/5 より手前に置く
const SHARP_MARGIN = 5;
// 奥の部屋のさらに先は、最もぼける距離のこの分の 1 に置く（絵柄が読める、弱いぼけ）
const BACKDROP_MARGIN = 4;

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

// 合焦面より奥の、最もぼけるまでの距離。遠くを見ている目は、その奥もほとんどぼけない。
// backdrop: 隣の部屋の奥の戸口の先を、弱いぼけで見せる距離（cm）と割合（0〜1）
export function rangeBehind(
  range: number,
  focus: number,
  backdrop: { distance: number; weight: number },
): number {
  const wide = Math.max(range, (backdrop.distance - focus) * BACKDROP_MARGIN);
  return range + (wide - range) * backdrop.weight;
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

// 出入り口越しの作品は、中心がこれだけ柱から離れて見えてから見つける（cm、作品の所で測って）。
// 柱に隠れて端しか見えない間は、見つめる物が画面に無くなる
const JAMB_HIDES_CM = 15;

// 行く先の作品の、目の位置からの向き（部屋の座標）と距離（cm）、頭の向きからの角度。
// 隣の部屋にあっても、出入り口越しに見えていれば見えているとみなす。見えなければ null
export function goalFrom(
  goal: Sight,
  x: number,
  z: number,
  yaw: number,
  roomTurned: boolean,
): { yaw: number; distance: number; angle: number } | null {
  const turned = goal.z > NEAR_SILL_Z && roomTurned;
  const dx = (turned ? -goal.x : goal.x) - x;
  const dz = (turned ? 2 * TURN_CENTER_Z - goal.z : goal.z) - z;
  const distance = Math.hypot(dx, dz);
  const facing = goal.yaw + (turned ? Math.PI : 0);
  if (-(dx * Math.sin(facing) + dz * Math.cos(facing)) < 0.2 * distance)
    return null;
  // 部屋の間の壁を、開口の中で抜けるか（壁の厚みの両側で見る）
  if (goal.z > NEAR_SILL_Z !== z > NEAR_SILL_Z)
    for (const side of [-0.5, 0.5]) {
      const u = (NEAR_SILL_Z + side * WALL_THICKNESS_CM - z) / dz;
      if (u > 0 && u < 1 && Math.abs(x + dx * u) > OPEN - JAMB_HIDES_CM * u)
        return null;
    }
  const to = Math.atan2(dx, dz);
  return { yaw: to, distance, angle: Math.abs(wrapAngle(to - yaw)) };
}

// 視線の近くにある絵は、当たっている壁と一緒に鮮明に見せる（壁紙だけが鮮明な瞬間を作らない）。
// 視線からこの角度（ラジアン）の内なら絵の所まで、外へ離れるにつれて壁の距離へ戻す。
// 一番近い 1 枚だけを選ぶと、選ぶ絵が替わる間、どの絵も鮮明でなくなる
const NOTICE: [number, number] = [(34 * Math.PI) / 180, (52 * Math.PI) / 180];
// 近くに絵が無いときは、一番近い絵の角度にこの分を足した範囲まで広げる。その絵が NOTICE_MOST より外なら広げない
const NOTICE_BEYOND: [number, number] = [
  (6 * Math.PI) / 180,
  (18 * Math.PI) / 180,
];
const NOTICE_MOST = (62 * Math.PI) / 180;
// 視線の周りで鮮明に見える広さ（視線からの角度、ラジアン）。視線が絵と絵の間に落ちたときは、一番近い絵へ
// 届くように、その絵までの角度のこの割合まで広げる
export const CLEAR_ANGLE = (11 * Math.PI) / 180;
const CLEAR_MOST = (24 * Math.PI) / 180;
const CLEAR_TO_PICTURE = 0.65;
// 鮮明に見せる奥行きの、手前と奥の距離の逆数と、鮮明に見える広さ。wall: 当たっている壁までの距離の逆数
export function noticed(
  sights: Sight[],
  x: number,
  z: number,
  // 視線の向きと、頭の向き
  yaw: number,
  head: number,
  roomTurned: boolean,
  wall: number,
): { near: number; far: number; clear: number; nearest: number } {
  const seen = sights.flatMap((sight) => {
    const from = sightFrom(sight, x, z, yaw, roomTurned);
    if (!from) return [];
    const fromHead = sightFrom(sight, x, z, head, roomTurned)?.angle ?? 0;
    return [{ ...from, fromHead: Math.min(fromHead, Math.PI / 3) }];
  });
  const nearest = Math.min(Math.PI, ...seen.map((s) => s.angle));
  // 近くに絵が無ければ、一番近い 1 枚が入るまで広げる
  const reach: [number, number] = [
    Math.max(NOTICE[0], nearest + NOTICE_BEYOND[0]),
    Math.max(NOTICE[1], nearest + NOTICE_BEYOND[1]),
  ];
  let near = wall;
  let far = wall;
  if (nearest < NOTICE_MOST)
    for (const { angle, distance, fromHead } of seen) {
      const weight = 1 - smoothstep(...reach, angle);
      // ぼけは画面の奥行きで決まるので、頭の向きに測った距離にする
      const depth = Math.max(30, distance * Math.cos(fromHead));
      const at = wall + (1 / depth - wall) * weight;
      near = Math.max(near, at);
      far = Math.min(far, at);
    }
  return {
    nearest,
    near,
    far,
    clear: Math.min(
      CLEAR_MOST,
      Math.max(CLEAR_ANGLE, CLEAR_TO_PICTURE * nearest),
    ),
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

// 視線が出入り口に入る手前から、向こうの部屋へピントを移し始める。視線から開口までの角度（ラジアン）
const DOOR_NEAR: [number, number] = [(4 * Math.PI) / 180, (20 * Math.PI) / 180];
const DOOR_STEP = Math.PI / 180;

// 視線の近くにある出入り口の、向こうの壁までの距離（cm）と、そこへ目を移している割合（0〜1）
export function doorAhead(
  x: number,
  z: number,
  yaw: number,
): { distance: number; weight: number } {
  // 敷居の厚みの中では、向いている側の部屋の壁
  if (Math.abs(z - NEAR_SILL_Z) <= WALL_THICKNESS_CM / 2)
    return { distance: wallDistance(x, z, yaw, true), weight: 1 };
  // 開口の両端の向きから、この角度より離れていれば、近くに無い
  const depth = NEAR_SILL_Z - z;
  const left = wrapAngle(Math.atan2(-OPEN - x, depth) - yaw);
  const right = wrapAngle(Math.atan2(OPEN - x, depth) - yaw);
  const around =
    left * right < 0 && Math.abs(left - right) < Math.PI
      ? 0
      : Math.min(Math.abs(left), Math.abs(right));
  if (around > DOOR_NEAR[1])
    return { distance: wallDistance(x, z, yaw, false), weight: 0 };
  for (let off = 0; off < DOOR_NEAR[1]; off += DOOR_STEP)
    for (const side of off === 0 ? [1] : [1, -1]) {
      const to = yaw + side * off;
      const distance = wallDistance(x, z, to, true);
      if (distance - wallDistance(x, z, to, false) > 1)
        return { distance, weight: 1 - smoothstep(...DOOR_NEAR, off) };
    }
  return { distance: wallDistance(x, z, yaw, false), weight: 0 };
}

// 隣の部屋の奥の戸口の先（展示室の写し）の、奥の壁までの距離（cm）と、視線がその戸口に近い割合（0〜1）
export function backdropAhead(
  x: number,
  z: number,
  yaw: number,
): { distance: number; weight: number } {
  const depth = FAR_SILL_Z - z;
  const end = 2 * TURN_CENTER_Z - BACK_WALL_Z - z;
  // 開口の両端の向き。視線がその間なら 0、外なら近いほうの端までの角度
  const left = wrapAngle(Math.atan2(-OPEN - x, depth) - yaw);
  const right = wrapAngle(Math.atan2(OPEN - x, depth) - yaw);
  const off =
    left * right < 0 && Math.abs(left - right) < Math.PI
      ? 0
      : Math.min(Math.abs(left), Math.abs(right));
  return {
    distance: Math.max(30, end),
    weight: depth > 0 ? 1 - smoothstep(...DOOR_NEAR, off) : 0,
  };
}

// 頭の向き yaw と、見たい向き want から、目の向き
// most: 画面の外を見ないための上限（stops.ts の screenView の gazeAngle）
export function eyeYaw(yaw: number, want: number, most: number): number {
  const lead = wrapAngle(want - yaw);
  const limit = Math.min(EYE_LEAD, most);
  return yaw + limit * Math.tanh(lead / limit);
}
