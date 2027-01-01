// 作品の間の歩きを、画面を使わずに 1 フレームずつ計算する。
// 近寄って見ていた所から歩き出し、行く先の作品の前に着くまで（components/canvas/TourCamera.tsx と同じ計算）
import { Vector3 } from "three/webgpu";
import { FLOOR_Y, VIEWER_EYE_HEIGHT_CM } from "@/lib/galleryRoom";
import { findGalleryVariant } from "@/lib/galleryVariants";
import {
  NEAR_SILL_Z,
  NEXT_ROOM_HANGINGS,
  NEXT_ROOM_WALLS,
  TURN_CENTER_Z,
} from "@/lib/nextRoom";
import { findRailFrame } from "@/lib/railFrames";
import { placeHangings } from "@/lib/roomLayout";
import {
  AROUND_MOST,
  AROUND_REACH,
  blurRange,
  FOCUS_RATE,
  goalFrom,
  rangeBehind,
  sightFrom,
  sightsOf,
  wallDistance,
} from "@/lib/tour/gaze";
import { smoothstep, wrapAngle } from "@/lib/tour/motion";
import { turnPoint } from "@/lib/tour/path";
import { STANDING_FOV_DEG, type TourStop, tourStops } from "@/lib/tour/stops";
import { createWalker } from "@/lib/tour/walker";

const placed = (() => {
  const variant = findGalleryVariant(null);
  const mona = findRailFrame("mona-lisa");
  if (!mona) throw new Error("モナリザの額縁がありません");
  return [
    ...placeHangings(variant, mona),
    ...placeHangings(variant, mona, {
      hangings: NEXT_ROOM_HANGINGS,
      walls: NEXT_ROOM_WALLS,
    }),
  ];
})();

// 壁の絵の位置と向き（図に描く）
export const makeSights = () =>
  placed.map((p) => ({
    id: p.hanging.id,
    center: { x: p.frameBack[0], z: p.frameBack[2] },
    facing: p.yaw,
  }));

export function makeStops(aspect: number): TourStop[] {
  return tourStops(placed, aspect);
}

const sights = sightsOf(placed);

// 決まった乱数（同じ種なら同じ歩き）
function seeded(seed: number) {
  let a = seed * 0x9e3779b1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Frame = {
  t: number;
  // 目の位置（cm）と頭の向き（ラジアン、連続）。部屋が回っても途切れない座標
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  // 揺れを含まない体の位置（今の部屋の座標）と、速さ、行く先
  bodyYaw: number;
  bodyX: number;
  bodyZ: number;
  vx: number;
  vz: number;
  speed: number;
  goal: number;
  // ピントの点（部屋が回っても途切れない座標）
  focusX: number;
  focusZ: number;
  // 見ている所のぼけ（0 で鮮明、1 で最もぼける。components/canvas/Effects.tsx と同じ計算。画面に出る量は、lib/averageBokeh.ts の上限の分だけ弱い）
  defocus: number;
  // 画面の中ほど（頭の向きから 30 度の内）に絵があるとき、画面に映っている絵のうち一番鮮明な物のぼけ。無ければ 0
  dull: number;
  // 視線のまわり 15 度の内に実際に映っている面（壁と、出入り口の向こうの壁）のうち、一番鮮明な所のぼけ
  haze: number;
  // 画面に映っている絵と、出入り口の奥のうち、一番鮮明な物のぼけ。端で切れた絵しか映っていなければ 0
  paper: number;
  // 行く先の作品が、画面に映っているか（幅 60cm の額縁の端まで。別の部屋にあるときは false）
  goalSeen: boolean;
  // 行く先の絵が映っているが、中ほど（中心から 15cm まで）が画面の端で切れている
  goalCut: boolean;
  // 視線が行く先の絵に届いた割合（0〜1。同じ部屋の中では、途中の絵を見終えるまで 0）
  reached: number;
  // 行く先の絵のぼけ（画面に映っているとき。出入り口越しも含む）。映っていなければ 0
  goalBlur: number;
  // 見ている向きからの、行く先の絵のずれ（ラジアン。見えない所にあれば null）と、着くまでの残り（cm）
  goalOff: number | null;
  left: number;
  // 画面に、絵の中心も出入り口も映っていない（壁紙と、端で切れた額縁だけ）
  empty: boolean;
  turned: boolean;
  // 見る人の座標が回ったフレームと、隣の部屋が回ったフレーム
  flipped: boolean;
  roomFlipped: boolean;
};

export type Move = { at: number; step?: 1 | -1; to?: number };

export const FPS = 60;
// 頭の向きからこの角度より外の絵は、横長の画面でも端で切れている
const WHOLE_ANGLE = (35 * Math.PI) / 180;

export function trace(options: {
  aspect: number;
  from: number;
  // 時刻（秒）ごとの操作。step: 次へ（1）・戻る（-1）、to: 作品の番号
  moves: Move[];
  seed: number;
  // 立っていた所: 絵からの距離（省略すると近寄った所）、横のずれ、頭の向き（度）、絵へ寄っている速さ
  distance?: number;
  side?: number;
  headDeg?: number;
  approaching?: number;
}): Frame[] {
  const { aspect, from, moves, seed } = options;
  const stops = makeStops(aspect);
  const rand = seeded(seed);
  // 横の画角の半分（ラジアン）
  const halfFovAt = (widen: number) =>
    Math.atan(Math.tan(((STANDING_FOV_DEG + widen) * Math.PI) / 360) * aspect);
  const walker = createWalker(stops, from, sights, aspect, rand);
  const stop = stops[from];
  const { center, yaw } = stop.frame;
  const d = options.distance ?? stop.closeDistance;
  const side = options.side ?? (rand() * 2 - 1) * 5;
  const position = new Vector3(
    center[0] + Math.sin(yaw) * d + Math.cos(yaw) * side,
    FLOOR_Y + VIEWER_EYE_HEIGHT_CM,
    center[2] + Math.cos(yaw) * d - Math.sin(yaw) * side,
  );
  const speed = options.approaching ?? 0;
  const pose = {
    position,
    velocity: { x: -Math.sin(yaw) * speed, z: -Math.cos(yaw) * speed },
    yaw:
      Math.atan2(center[0] - position.x, center[2] - position.z) -
      ((options.headDeg ?? 0) * Math.PI) / 180,
    yawRate: 0,
    pitch: Math.atan2(center[1] - position.y, d),
    pitchRate: 0,
    roll: 0,
  };
  const frames: Frame[] = [];
  let next = 0;
  let last = 0;
  const standing = walker.turned();
  let turned = false;
  let roomTurned = false;
  // 部屋が回った回数の分だけ戻して、途切れない座標にする
  let spun = false;
  const body = new Vector3();
  let before: { x: number; z: number } | null = null;
  let focus = 0;
  let range = 0;
  for (let i = 0; i < 60 * FPS; i++) {
    const t = i / FPS;
    while (next < moves.length && t >= moves[next].at) {
      const move = moves[next++];
      if (move.to !== undefined) walker.goTo(move.to, pose);
      else walker.request(move.step ?? 1, pose);
    }
    const out = walker.step(i === 0 ? 0 : 1 / FPS);
    const halfFov = halfFovAt(out.widen);
    if (Number.isNaN(out.yaw + out.position.x))
      throw new Error(`計算が壊れた（${from} から、${JSON.stringify(moves)}）`);
    const flipped = walker.turned() !== turned && i > 0;
    turned = walker.turned();
    const roomFlipped = i > 0 && walker.roomTurned() !== roomTurned;
    roomTurned = walker.roomTurned();
    if (flipped && out.position.z > NEAR_SILL_Z) spun = !spun;
    const x = spun ? -out.position.x : out.position.x;
    const z = spun ? 2 * TURN_CENTER_Z - out.position.z : out.position.z;
    const y = out.yaw + (spun ? Math.PI : 0);
    last = i === 0 ? y : last + wrapAngle(y - last);
    // 揺れを含まない体の位置を、部屋の座標に直す
    body.copy(walker.state.point);
    if (turned) turnPoint(body);
    const at = {
      x: spun ? -body.x : body.x,
      z: spun ? 2 * TURN_CENTER_Z - body.z : body.z,
    };
    const sign = spun ? -1 : 1;
    // 歩き出したフレームで部屋が回ったら、始めの速度も回す
    const first = turned === standing ? 1 : -1;
    const vx = before
      ? (at.x - before.x) * FPS * sign
      : pose.velocity.x * first;
    const vz = before
      ? (at.z - before.z) * FPS * sign
      : pose.velocity.z * first;
    before = at;
    const fx = walker.focus.point.x - out.position.x;
    const fz = walker.focus.point.z - out.position.z;
    // 画面のピント: 決めた点を少し遅れて追う
    const depth = Math.hypot(fx, fz);
    const sharp: [number, number] =
      out.arrived === null ? walker.focus.sharp : [depth, depth];
    focus =
      i === 0
        ? depth
        : focus + (depth - focus) * (1 - Math.exp(-FOCUS_RATE / FPS));
    const reach = blurRange(focus, sharp);
    range = Math.max(reach, range + (reach - range) * (1 - Math.exp(-3 / FPS)));
    const behind = rangeBehind(range, focus, walker.focus.backdrop);
    // 合焦面からの離れ具合（1 で最もぼける。手前と奥で幅が違う）
    const awayAt = (d: number) =>
      Math.abs(d - focus) / (d > focus ? behind : range);
    const blurAt = (d: number) => smoothstep(0, 1, awayAt(d));
    // 視線の周りのぼけは、components/canvas/Effects.tsx の beside と同じ計算
    const aim = Math.atan2(fx, fz);
    let central = false;
    let shown = false;
    // 画面の端で切れていない絵のぼけ
    const whole: number[] = [];
    const inView = sights.flatMap((s) => {
      const { x: ex, z: ez } = out.position;
      const seen = sightFrom(s, ex, ez, out.yaw, walker.roomTurned());
      // 額縁の端（幅 60cm とみなす）が映っていれば数える
      if (!seen || seen.angle > halfFov + Math.atan2(30, seen.distance) * 0.7)
        return [];
      if (seen.angle < Math.PI / 6) central = true;
      if (seen.angle < halfFov) shown = true;
      const offset = sightFrom(s, ex, ez, aim, walker.roomTurned())?.angle ?? 0;
      const clear = walker.focus.clearCm / depth;
      const beside =
        smoothstep(clear, clear * AROUND_REACH, Math.tan(offset)) *
        walker.focus.around *
        AROUND_MOST;
      const away = awayAt(seen.distance * Math.cos(seen.angle));
      const blurred = smoothstep(0, 1, away + beside);
      if (seen.angle < WHOLE_ANGLE) whole.push(blurred);
      return [blurred];
    });
    const { x: ex, z: ez } = out.position;
    const wide = Math.min(Math.PI / 12, halfFov);
    const haze = Math.min(
      ...[-1, -2 / 3, -1 / 3, 0, 1 / 3, 2 / 3, 1].map((k) => {
        const to = aim + k * wide;
        return blurAt(wallDistance(ex, ez, to, true) * Math.cos(to - out.yaw));
      }),
    );
    // 出入り口の奥: 画面を横に 21 本に分け、開口を抜ける向きの奥の面
    const doorway = Array.from({ length: 21 }, (_, k) => {
      const to = out.yaw + (k / 10 - 1) * halfFov;
      const open = wallDistance(ex, ez, to, true);
      if (open - wallDistance(ex, ez, to, false) < 1) return 1;
      const clear = walker.focus.clearCm / depth;
      const beside =
        smoothstep(clear, clear * AROUND_REACH, Math.tan(Math.abs(to - aim))) *
        walker.focus.around *
        AROUND_MOST;
      const away = awayAt(open * Math.cos(to - out.yaw));
      return smoothstep(0, 1, away + beside);
    });
    const through = doorway.filter((b) => b < 1);
    const goalFrame = stops[walker.goalIndex()].frame;
    const goalSight = goalFrom(
      { x: goalFrame.center[0], z: goalFrame.center[2], yaw: goalFrame.yaw },
      ex,
      ez,
      out.yaw,
      walker.roomTurned(),
    );
    frames.push({
      haze,
      paper:
        whole.length + through.length > 0 ? Math.min(...inView, ...through) : 0,
      goalCut:
        goalSight !== null &&
        goalSight.angle < halfFov + Math.atan2(60, 2 * goalSight.distance) &&
        goalSight.angle > halfFov - Math.atan2(15, goalSight.distance),
      empty: !shown && doorway.every((d) => d === 1),
      goalOff: goalSight?.angle ?? null,
      reached: walker.state.reached,
      left: walker.state.route ? walker.state.route.length - walker.state.d : 0,
      goalBlur:
        goalSight !== null &&
        goalSight.angle < halfFov - Math.atan2(15, goalSight.distance)
          ? smoothstep(
              0,
              1,
              awayAt(goalSight.distance * Math.cos(goalSight.angle)) +
                smoothstep(
                  walker.focus.clearCm / depth,
                  (walker.focus.clearCm / depth) * AROUND_REACH,
                  Math.tan(
                    Math.min(1.5, Math.abs(wrapAngle(goalSight.yaw - aim))),
                  ),
                ) *
                  walker.focus.around *
                  AROUND_MOST,
            )
          : 0,
      goalSeen:
        goalSight !== null &&
        goalSight.angle < halfFov + Math.atan2(60, 2 * goalSight.distance),
      t,
      x,
      y: out.position.y,
      z,
      yaw: last,
      pitch: out.pitch,
      roll: out.roll,
      bodyYaw: out.yaw,
      bodyX: body.x,
      bodyZ: body.z,
      vx,
      vz,
      speed: Math.hypot(vx, vz),
      goal: walker.goalIndex(),
      defocus: Math.max(blurAt(sharp[0]), blurAt(sharp[1])),
      dull: central ? Math.min(...inView) : 0,
      focusX: spun ? -walker.focus.point.x : walker.focus.point.x,
      focusZ: spun
        ? 2 * TURN_CENTER_Z - walker.focus.point.z
        : walker.focus.point.z,
      turned,
      flipped,
      roomFlipped,
    });
    if (out.arrived !== null) {
      if (next >= moves.length) break;
      // 着いた所から、また歩き出す
      pose.position.copy(out.position);
      pose.velocity = { x: 0, z: 0 };
      pose.yaw = out.yaw;
      pose.pitch = out.pitch;
    }
  }
  return frames;
}
