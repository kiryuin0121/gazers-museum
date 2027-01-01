import type { Vector3 } from "three/webgpu";
import { BACK_WALL_Z, DOORWAY, ROOM, WALLS } from "@/lib/galleryRoom";
import {
  FAR_SILL_Z,
  NEAR_SILL_Z,
  NEXT_ROOM,
  NEXT_ROOM_START_Z,
} from "@/lib/nextRoom";
import { type Curve, type P, solveCurve } from "./curve";
import { mod, smoothstep, wrapAngle } from "./motion";
import type { TourPath } from "./path";
import { PERIMETER, type TourStop } from "./stops";

// 今いる所から行く先の作品の前までの、1 本の線。歩き出すときと、途中で行く先を変えたときに引く。
// 立っている向きから踏み出し、壁の絵の前を通りながら向きを変え、作品の前へ曲がり込んで着く（lib/tour/curve.ts）

const rad = Math.PI / 180;
// 壁に掛かった絵を見ながら歩ける、壁からの距離（cm）と、毎回の違い（±）: 同じ部屋の作品へ歩くときと、敷居との間
const WALL_WALK_CM = 140;
// 縦長の画面では、絵の左右が切れないように、壁からもう少し離れる（足す距離、cm）
const WALL_WALK_NARROW_CM = 50;
const WALL_WALK_TO_DOOR_CM = 180;
const WALL_WALK_JITTER_CM = 14;
// 行く先の作品へ、壁沿いの線から近寄る距離（cm）と、その手前の角から線が壁を離れていく割合（角では壁の奥まで進む）
const APPROACH_CM = 40;
const LEAVE_WALL = 0.1;
// 壁沿いの線に沿う強さ。0 だと部屋を斜めに横切り、大きいと角を直角に回る。
// 展示室の作品から作品へは、途中の壁の奥まで進んでから曲がる。早く曲がると、行く先の絵へまっすぐ寄る時間ばかりになり、
// 途中の絵を見て回っているように見えない（2026-12-30 に不合格）
// 近い作品と遠い作品（STROLL_CM）での値。近いと、角の奥まで進む余地が小さいので、強く沿わせる
const FOLLOW_WALLS: [number, number] = [7, 4];
const FOLLOW = 0.6;
// 敷居との間で、部屋の角の壁沿いの線から、まっすぐ結んだ線のほうへ寄せる割合
const CUT_TO_DOOR = 0.7;
// 敷居から入って作品へ向かうときは、あまり寄せず、途中の壁の前を通る。作品が敷居の正面にあるときは、入ってきた
// 勢いの側の壁沿いに回る。敷居から作品までまっすぐ歩くと、正面を向いたまま寄るだけになり、ズームに見える。
// 戸口の側の角は、この割合だけ内側を通る
const CUT_FROM_DOOR = 0;
const CUT_BESIDE_DOOR = 0.5;
const FOLLOW_FROM_DOOR = 1.5;
// 角を回って壁沿いに進むのは、行く先までの壁の長さが部屋の一周のこの割合まで。それより遠ければ部屋を横切る
const ALONG_WALLS = 0.42;
// 絵の前に立った所から踏み出す向き（立っている向きから。ラジアン）と、外れてよい幅
const FIRST_STEP = 78 * rad;
// 隣の部屋から出るときは、戸口がほぼ真後ろにある。はじめから戸口の側へ踏み出し、脇の絵のほうへふくらまない
const FIRST_STEP_OUT = 120 * rad;
const FIRST_STEP_SLACK = 20 * rad;
// 歩いている向きから引き直すときに、外れてよい幅
const MOVING_SLACK = 2 * rad;
// 着くときに、作品の正面から外れてよい幅。残りは、足を止める間に向き直る
const ARRIVE_SLACK = 42 * rad;
// 行く先がこれより近ければ、曲がらずに寄る（cm）
const STEP_OVER_CM = 100;
// 壁と柱から離れて歩く距離（cm）
const WALL_CLEAR_CM = 85;
const JAMB_CLEAR_CM = 42;
// 戸口のある壁から離れて歩く距離（cm）と、柱から離れるにつれてそこまで広げる割合。壁に沿って戸口へ入ると、
// 手前の絵と柱が画面をふさぎ、くぐりながら大きく曲がることになる
const SILL_WALL_CLEAR_CM = 160;
// 隣の部屋では、戸口の脇に大きな風景画があるので、もう少し離れる（cm）
const SILL_WALL_CLEAR_NEXT_CM = 200;
const CLEAR_SLOPE = 1.4;
const CLEAR_SLOPE_NEXT = 1.6;
// ほぼ真後ろへ向かうときだけ、右回りと左回りの両方を比べる（ラジアン）。近い側があるのに遠回りに回ると、
// 部屋を見せるためにカメラを回しているように見える
const EITHER_WAY = 165 * rad;
const EITHER_WAY_MOVING = 90 * rad;
// 着いて作品を向くまでに体が回る角度を、線の無理（Curve の cost）に足す重み（1 ラジアンあたり）。
// 短い線でも、部屋を一周して見せる回り方は選ばない
const TURN_COST = 20;
// 歩きながら引き返すときに、見ながら来た壁の側を選びやすくする角度（ラジアン）と、線の無理の重み
const BACK_BY_WALL = 40 * rad;
const BACK_COST = 0.5;
// ここまでに回った分をほどく側を選びやすくする割合と、その上限（ラジアン）。同じ側へ回り続けると、部屋を一周して戻る
const UNWIND = 1;
const UNWIND_MOST = 90 * rad;
// 線の無理がこれより大きければ、別の線も引いて比べる。壁に沿わせるときは、沿いきれない分も無理に数えられる
const HARD = 40;
const HARD_BY_WALLS = 200;
// 歩く速さは、曲がりの半径がこれより小さいと、その 1/3 乗に従って落ちる（人の歩行の実測に従う）
const EASY_RADIUS_CM = 130;
// 普段の歩く速さ（cm/s）
export const WALK_SPEED = 80;
// 展示室の作品から作品へは、眺めながらゆっくり歩く。近い作品ほどゆっくり（人は遠くへ行くときほど速く歩く）:
// 近い作品・遠い作品とみなす、壁沿いの長さ（cm）と、普段の速さに対する割合
const STROLL_CM: [number, number] = [500, 1200];
const STROLL: [number, number] = [0.75, 0.92];
// 敷居から展示室へ入って歩くときの同じ割合と、そこまで緩める距離（cm）
const STROLL_FROM_DOOR = 0.85;
const STROLL_FROM_DOOR_CM = 200;
// 部屋の角を丸める、角からの長さ（近い作品と遠い作品、cm）と、分ける数
const ROUND_CM: [number, number] = [100, 200];
const ROUND_STEPS = 6;
// 曲がりの手前で速さを落とす強さ（cm/s²）
const SLOWING = 32;

export type Route = {
  // 線の長さ（cm）
  length: number;
  // すぐそこへ、曲がらずに寄るだけの線か（横や後ろ向きに寄ることもあるので、頭は進む向きを見ない）
  short: boolean;
  // またぐ敷居: 始めからの位置（cm）と、一周の目盛りの弧長
  sills: { d: number; s: number }[];
  // 始めから d cm の所の、無理なく歩ける速さ（普段の速さに対する割合）
  paceAt(d: number): number;
  // 始めから d cm の所の、曲がりの強さ（1/cm）と進む向き（途切れずに続く角度）
  bendAt(d: number): number;
  yawAt(d: number): number;
  // 始めから d cm の所の点を point に入れ、一周の目盛りの弧長を返す
  at(d: number, point: Vector3): number;
};

type RouteStart = {
  // 今いる所（一続きの座標）と、その弧長
  point: P;
  s: number;
  // 立っている向き。歩いているときは進む向きと、曲がりの強さ
  yaw: number;
  bend: number | null;
  moving: boolean;
  // 立っていた所から、ここまでに頭が回った角度（正が左。歩いているときだけ使う）
  turned: number;
};

const FRONT_Z = BACK_WALL_Z + ROOM.depth;

// 近すぎる分が most（cm）を超えたら、強く押し返す（肩が当たる。敷居の中で行き先を続けて変えたときに起きる）
const PRESS = 5;
const pressed = (close: number, most: number) =>
  close + PRESS * Math.max(0, close - most);

// 一続きの座標の点が、壁や敷居の柱に近すぎる分（cm）
function tooClose(x: number, z: number): number {
  const side = Math.abs(x);
  const toSill = Math.min(Math.abs(z - NEAR_SILL_Z), Math.abs(z - FAR_SILL_Z));
  const half = (NEXT_ROOM_START_Z - FRONT_Z) / 2;
  // 敷居のある壁: 開口の前では柱の角までの距離、ほかでは壁の面までの距離。
  // 柱のそばは肩が触れない程度まで寄れるので、斜めにもくぐれる
  const beyond = side - DOORWAY.width / 2;
  const face = toSill - half;
  const away = beyond > 0 ? face : Math.hypot(beyond, Math.max(0, face));
  const inNext = z > NEAR_SILL_Z && z < FAR_SILL_Z;
  const clear = Math.min(
    inNext ? SILL_WALL_CLEAR_NEXT_CM : SILL_WALL_CLEAR_CM,
    JAMB_CLEAR_CM +
      Math.max(0, beyond) * (inNext ? CLEAR_SLOPE_NEXT : CLEAR_SLOPE),
  );
  const sill = pressed(clear - away, 10);
  const width = inNext ? NEXT_ROOM.width : ROOM.width;
  const wall = side - (width / 2 - WALL_CLEAR_CM);
  const back = Math.max(
    BACK_WALL_Z + WALL_CLEAR_CM - z,
    z - (NEAR_SILL_Z + FAR_SILL_Z - BACK_WALL_Z - WALL_CLEAR_CM),
  );
  return Math.max(sill, pressed(Math.max(wall, back), 40));
}

// 展示室の点に一番近い壁の、周長の座標（部屋の座標）
function perimeterNear(p: P): number {
  let best = 0;
  let near = Number.POSITIVE_INFINITY;
  for (const { wall, start } of PERIMETER.walls) {
    const [nx, , nz] = wall.normal;
    const x = p.x - wall.center[0];
    const z = p.z - wall.center[2];
    const away = x * nx + z * nz;
    if (away >= near) continue;
    near = away;
    // 壁を向いて右が正
    best = start + wall.length / 2 + (x * nz - z * nx);
  }
  return best;
}

// 展示室の中で、a から b へ壁沿いに歩くときに回る角の点（部屋の座標）。direction: 周長が増える向きが 1
function corners(
  from: number,
  to: number,
  direction: number,
  // 壁から離れて歩く距離（壁ごと、cm）
  away: (wall: number) => number,
): P[] {
  const span = mod((to - from) * direction, PERIMETER.length);
  return PERIMETER.walls
    .map(({ start }, i) => {
      const before = (i + WALLS.length - 1) % WALLS.length;
      const next = WALLS[i].normal;
      const previous = WALLS[before].normal;
      const ahead = mod((start - from) * direction, PERIMETER.length);
      const { wall } = PERIMETER.walls[i];
      // 壁を向いて左の端
      const x = wall.center[0] - (wall.normal[2] * wall.length) / 2;
      const z = wall.center[2] + (wall.normal[0] * wall.length) / 2;
      return {
        ahead,
        p: {
          x: x + next[0] * away(i) + previous[0] * away(before),
          z: z + next[2] * away(i) + previous[2] * away(before),
        },
      };
    })
    .filter(({ ahead }) => ahead < span)
    .sort((a, b) => a.ahead - b.ahead)
    .map(({ p }) => p);
}

const lengthOf = (line: P[]) =>
  line.reduce(
    (sum, p, i) =>
      i === 0 ? 0 : sum + Math.hypot(p.x - line[i - 1].x, p.z - line[i - 1].z),
    0,
  );

// 折れ線の角を丸める。角のままだと、線が角に沿おうとして、その前後で波打つ
function rounded(line: P[], radius: number): P[] {
  const out = [line[0]];
  for (let i = 1; i < line.length - 1; i++) {
    const [a, p, b] = [line[i - 1], line[i], line[i + 1]];
    const toA = Math.hypot(a.x - p.x, a.z - p.z);
    const toB = Math.hypot(b.x - p.x, b.z - p.z);
    const cut = Math.min(radius, toA / 2, toB / 2);
    if (cut < 1) {
      out.push(p);
      continue;
    }
    for (let k = 0; k <= ROUND_STEPS; k++) {
      const u = k / ROUND_STEPS;
      const fromA = (cut / toA) * (1 - u) ** 2;
      const fromB = (cut / toB) * u ** 2;
      out.push({
        x: p.x + (a.x - p.x) * fromA + (b.x - p.x) * fromB,
        z: p.z + (a.z - p.z) * fromA + (b.z - p.z) * fromB,
      });
    }
  }
  out.push(line[line.length - 1]);
  return out;
}

// 点 p に一番近い、a と b を結ぶ線の上の点
function nearestOnLine(a: P, b: P, p: P): P {
  const x = b.x - a.x;
  const z = b.z - a.z;
  const t = ((p.x - a.x) * x + (p.z - a.z) * z) / Math.max(1, x * x + z * z);
  const k = Math.min(1, Math.max(0, t));
  return { x: a.x + x * k, z: a.z + z * k };
}

// すぐそこの行く先へ、まっすぐ寄る線
function stepOver(from: P, to: P, distance: number): Curve {
  const yaw = Math.atan2(to.x - from.x, to.z - from.z);
  return {
    cost: 0,
    length: Math.max(1, distance),
    points: [from, to],
    yaw: [yaw, yaw],
    gates: [],
  };
}

export function planRoute(
  path: TourPath,
  stops: TourStop[],
  start: RouteStart,
  target: number,
  // 行く先の作品を正面から見る向き（一続きの座標）
  facing: number,
  // 毎回の違い（-1〜1）
  jitter: number,
  // 縦長の画面の度合い（0〜1）
  narrow: number,
): Route {
  const direction = Math.sign(target - start.s) || 1;
  const goalStop = stops[indexAt(path, target)];
  const goal = path.standAt(target);

  // 通る所を順に並べる: 今いる所、（途中の作品の前、敷居）、行く先
  type Station = P & { s: number; perimeter: number | null; sill: boolean };
  const turnedRoom = (s: number) => path.turnedAt(s);
  const roomPoint = (p: P, turned: boolean): P =>
    turned ? { x: -p.x, z: NEAR_SILL_Z + FAR_SILL_Z - p.z } : p;
  const sills: Station[] = [];
  for (let at = start.s; ; ) {
    const s = at + direction * path.toSill(at, direction);
    if ((target - s) * direction <= 0) break;
    const { x, z } = path.sillAt(s);
    sills.push({ x, z, s, perimeter: PERIMETER_AT_DOOR, sill: true });
    at = s + direction;
  }
  const away =
    (sills.length
      ? WALL_WALK_TO_DOOR_CM
      : WALL_WALK_CM + WALL_WALK_NARROW_CM * narrow) +
    jitter * WALL_WALK_JITTER_CM;
  // 行く先の作品の壁では、鑑賞位置へ向けて壁から少しずつ離れる。ずっと近くを歩くと、最後に作品から後ずさりして着く
  const goalAt = goalStop.perimeter ?? 0;
  const goalWall = PERIMETER.walls.findLastIndex(
    ({ start: at }) => at <= goalAt,
  );
  const { start: from, wall } = PERIMETER.walls[goalWall];
  const fromCorner =
    direction > 0 ? goalAt - from : from + wall.length - goalAt;
  const byGoal = Math.max(
    away,
    goalStop.viewingDistance + APPROACH_CM - LEAVE_WALL * fromCorner,
  );
  const awayFrom = (wall: number) =>
    sills.length === 0 && wall === goalWall ? byGoal : away;
  const hereTurned = turnedRoom(start.s + direction * 0.01);
  const here = roomPoint(start.point, hereTurned);
  const standing = stops[indexAt(path, start.s)];
  const stations: Station[] = [
    {
      ...start.point,
      s: start.s,
      // 作品の前では、その作品の壁（部屋の角の近くでは、隣の壁のほうが近いことがある）
      perimeter: standing
        ? standing.perimeter
        : here.z < NEAR_SILL_Z
          ? perimeterNear(here)
          : null,
      sill: false,
    },
    ...sills,
  ];
  // 敷居をまたがずに作品の前を通り抜けるときは、その前を通る
  if (sills.length === 0)
    path.stopS.forEach((base, i) => {
      const s = base + Math.round((target - base) / path.length) * path.length;
      for (const at of [s - path.length, s, s + path.length])
        if ((at - start.s) * direction > 1 && (target - at) * direction > 1) {
          const { x, z } = path.standAt(at);
          stations.push({
            x,
            z,
            s: at,
            perimeter: stops[i].perimeter,
            sill: false,
          });
        }
    });
  stations.sort((a, b) => (a.s - b.s) * direction);
  stations.push({
    x: goal.x,
    z: goal.z,
    s: target,
    perimeter: goalStop.perimeter,
    sill: false,
  });

  // 沿って歩く折れ線: 展示室の中では、壁の角を回る
  const guide: P[] = [start.point];
  for (let i = 1; i < stations.length; i++) {
    const [a, b] = [stations[i - 1], stations[i]];
    if (a.perimeter !== null && b.perimeter !== null) {
      const turned = turnedRoom((a.s + b.s) / 2);
      // 作品どうしは一周する向きに、敷居との間と、部屋の中ほどからは近い側へ回る
      const door = a.sill || b.sill;
      const nearer = door || (i === 1 && !standing);
      const around = nearer
        ? mod(b.perimeter - a.perimeter, PERIMETER.length) <
          PERIMETER.length / 2
          ? 1
          : -1
        : direction;
      const span = mod((b.perimeter - a.perimeter) * around, PERIMETER.length);
      if (!door || span < PERIMETER.length * ALONG_WALLS)
        for (const p of corners(a.perimeter, b.perimeter, around, awayFrom)) {
          const corner = roomPoint(p, turned);
          // 角の内側を通る: a と b を結ぶ直線のほうへ寄せる
          const { x, z } = nearestOnLine(a, b, corner);
          const cut = b.sill ? CUT_TO_DOOR : a.sill ? CUT_FROM_DOOR : 0;
          guide.push({
            x: corner.x + (x - corner.x) * cut,
            z: corner.z + (z - corner.z) * cut,
          });
        }
      else if (a.sill && !b.sill && i > 0) {
        const before = stations[i - 2];
        // 入ってきた向きが、作品へまっすぐ向かう線のどちら側か
        const side = Math.sign(
          (b.z - a.z) * (a.x - before.x) - (b.x - a.x) * (a.z - before.z),
        );
        corners(a.perimeter, b.perimeter, side, awayFrom).forEach((p, k) => {
          const corner = roomPoint(p, turned);
          const { x, z } = nearestOnLine(a, b, corner);
          const cut = k === 0 ? CUT_BESIDE_DOOR : 0;
          guide.push({
            x: corner.x + (x - corner.x) * cut,
            z: corner.z + (z - corner.z) * cut,
          });
        });
      }
    }
    guide.push({ x: b.x, z: b.z });
  }

  // 踏み出す向き: 立っているなら行く先の側へ斜めに、歩いているならそのまま
  const first = Math.atan2(guide[1].x - guide[0].x, guide[1].z - guide[0].z);
  const turn = wrapAngle(first - start.yaw);
  const straight = sills.length === 0 && stations.length === 2;
  // ほぼ真後ろへ向かうときと、歩きながら引き返すときは、右回りと左回りの両方の線を引いて比べる
  const side = Math.sign(turn) || 1;
  const either = start.moving ? EITHER_WAY_MOVING : EITHER_WAY;
  const sides = Math.abs(turn) > either ? [side, -side] : [side];
  // 着く間際に行き先を戻したときなど、行く先がすぐそこなら、曲がらずに寄る（短すぎて、曲がる線は引けない）
  const near = Math.hypot(goal.x - start.point.x, goal.z - start.point.z);
  if (straight && near < STEP_OVER_CM) sides.length = 0;
  const solve = (side: number, line: P[], follow: number) =>
    solveCurve({
      start: start.point,
      startYaw: start.moving
        ? start.yaw
        : start.yaw +
          side *
            Math.min(
              Math.abs(turn),
              here.z > NEAR_SILL_Z && sills.length > 0
                ? FIRST_STEP_OUT
                : FIRST_STEP,
            ),
      startSlack: start.moving ? MOVING_SLACK : FIRST_STEP_SLACK,
      startBend: start.bend,
      side,
      gates: sills,
      goal,
      endYaw: facing,
      endSlack: ARRIVE_SLACK,
      guide: line,
      follow,
      tooClose,
    });
  const byWalls = sills.length === 0 && goalStop.perimeter !== null;
  const far = smoothstep(...STROLL_CM, lengthOf(guide));
  const between = ([near, distant]: [number, number]) =>
    near + (distant - near) * far;
  const curves = sides.map((side) =>
    byWalls
      ? solve(side, rounded(guide, between(ROUND_CM)), between(FOLLOW_WALLS))
      : goalStop.perimeter !== null
        ? solve(
            side,
            rounded(guide, ROUND_CM[0]),
            start.moving ? FOLLOW : FOLLOW_FROM_DOOR,
          )
        : solve(side, guide, FOLLOW),
  );
  // 敷居の中で引き返したときなど、壁沿いの線からは無理のない線が見つからないことがある。通る所だけを決めて引き直す
  const hard = byWalls ? HARD_BY_WALLS : HARD;
  if (curves.length && Math.min(...curves.map(({ cost }) => cost)) > hard)
    curves.push(...[1, -1].map((side) => solve(side, stations, 0)));
  // 立っている所からは、着くまでに体が回る角度で比べる。歩いている途中の引き返しでは、行く先の作品が目に入るまでに
  // 頭が回る角度で比べ、差が小さければ、見ながら来た壁の側へ回る（反対へ回ると、部屋を一周して見せる動きになる）
  const toPicture = wrapAngle(
    Math.atan2(
      goal.x + Math.sin(facing) * goalStop.viewingDistance - start.point.x,
      goal.z + Math.cos(facing) * goalStop.viewingDistance - start.point.z,
    ) - start.yaw,
  );
  const wallSide = Math.sign(wrapAngle(facing - start.yaw)) || 1;
  const lookBack = (side: number) =>
    (toPicture * side >= 0
      ? Math.abs(toPicture)
      : 2 * Math.PI - Math.abs(toPicture)) -
    (side === wallSide ? BACK_BY_WALL : 0) -
    (side * start.turned < 0
      ? Math.min(Math.abs(start.turned) * UNWIND, UNWIND_MOST)
      : 0);
  const effort = ({ cost, yaw }: Curve) => {
    if (start.moving)
      return (
        BACK_COST * cost +
        TURN_COST *
          lookBack(Math.sign(yaw[Math.floor(yaw.length / 3)] - yaw[0]) || 1)
      );
    const end = yaw[yaw.length - 1];
    let turned = Math.abs(wrapAngle(facing - end));
    for (let i = 1; i < yaw.length; i++)
      turned += Math.abs(yaw[i] - yaw[i - 1]);
    return cost + TURN_COST * turned;
  };
  const curve = curves.length
    ? curves.reduce((a, b) => (effort(b) < effort(a) ? b : a))
    : stepOver(start.point, goal, near);

  const { points, yaw, length } = curve;
  const count = points.length - 1;
  const h = length / count;
  const bends = yaw.map((_, i) => {
    const a = Math.max(0, i - 1);
    const b = Math.min(count, i + 1);
    return (yaw[b] - yaw[a]) / ((b - a) * h);
  });
  // 曲がりの手前から、落とせる速さで下げておく
  const stroll = byWalls ? between(STROLL) : 1;
  // 敷居から展示室へ入ったら、絵を見て回る速さへ緩める
  const entered =
    sills.length > 0 && goalStop.perimeter !== null
      ? curve.gates[sills.length - 1] * length
      : null;
  const strollAt = (d: number) =>
    entered === null
      ? stroll
      : 1 -
        (1 - STROLL_FROM_DOOR) *
          smoothstep(0, STROLL_FROM_DOOR_CM, d - entered);
  const pace = bends.map((bend, i) =>
    Math.min(
      strollAt(i * h),
      Math.cbrt(1 / Math.max(1e-6, Math.abs(bend) * EASY_RADIUS_CM)),
    ),
  );
  for (let i = count - 1; i >= 0; i--)
    pace[i] = Math.min(
      pace[i],
      Math.sqrt(pace[i + 1] ** 2 + (2 * SLOWING * h) / WALK_SPEED ** 2),
    );
  const read = (values: number[], d: number) => {
    const x = Math.min(count, Math.max(0, d / h));
    const i = Math.min(count - 1, Math.floor(x));
    return values[i] + (values[i + 1] - values[i]) * (x - i);
  };
  const crossed = sills.map((sill, k) => ({
    d: curve.gates[k] * length,
    s: sill.s,
  }));
  const marks = [{ d: 0, s: start.s }, ...crossed, { d: length, s: target }];

  return {
    length,
    short: curves.length === 0,
    sills: crossed,
    paceAt: (d) => read(pace, d),
    bendAt: (d) => read(bends, d),
    yawAt: (d) => read(yaw, d),
    at(d, point) {
      const q = Math.min(length, Math.max(0, d));
      const i = Math.min(count - 1, Math.floor(q / h));
      const u = q / h - i;
      const [a, b] = [points[i], points[i + 1]];
      // 折れ線の角が速さに出ないように、両端の進む向きに合わせた 3 次の曲線でつなぐ
      const u2 = u * u;
      const u3 = u2 * u;
      const from = u3 - 2 * u2 + u;
      const to = u3 - u2;
      const mix = 3 * u2 - 2 * u3;
      point.set(
        a.x +
          (b.x - a.x) * mix +
          h * (Math.sin(yaw[i]) * from + Math.sin(yaw[i + 1]) * to),
        0,
        a.z +
          (b.z - a.z) * mix +
          h * (Math.cos(yaw[i]) * from + Math.cos(yaw[i + 1]) * to),
      );
      let k = 1;
      while (k < marks.length - 1 && marks[k].d < q) k++;
      const [m, n] = [marks[k - 1], marks[k]];
      return m.s + ((n.s - m.s) * (q - m.d)) / Math.max(1e-6, n.d - m.d);
    },
  };
}

// 弧長 s の作品の番号
export function indexAt(path: TourPath, s: number): number {
  return path.stopS.findIndex((base) => {
    const d = mod(s - base, path.length);
    return Math.min(d, path.length - d) < 1;
  });
}

// 展示室の出入り口の、周長の座標（手前の壁の真ん中）
const PERIMETER_AT_DOOR = (() => {
  const entry = PERIMETER.walls.find(({ wall }) => wall.id === "front");
  if (!entry) throw new Error("手前の壁がありません");
  return entry.start + entry.wall.length / 2;
})();
