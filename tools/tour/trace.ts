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
import { wrapAngle } from "@/lib/tour/motion";
import { type TourStop, tourStops } from "@/lib/tour/stops";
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

// 決まった乱数（同じ種なら同じ歩き）
export function seeded(seed: number) {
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
  // 行く先の絵が目に入っているか
  noticed: boolean;
  turned: boolean;
  // 隣の部屋が回ったフレーム
  flipped: boolean;
};

export type Move = { at: number; step?: 1 | -1; to?: number };

export const FPS = 60;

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
  const walker = createWalker(stops, from, rand);
  const stop = stops[from];
  const { center, yaw } = stop.frame;
  const d = options.distance ?? stop.closeDistance;
  const side = options.side ?? (rand() * 2 - 1) * 5;
  const halfFov = Math.atan(Math.tan((27.5 * Math.PI) / 180) * aspect);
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
    focus: new Vector3(...center),
    halfFov,
  };
  const frames: Frame[] = [];
  let next = 0;
  let last = 0;
  let turned = false;
  // 部屋が回った回数の分だけ戻して、途切れない座標にする
  let spun = false;
  for (let i = 0; i < 60 * FPS; i++) {
    const t = i / FPS;
    while (next < moves.length && t >= moves[next].at) {
      const move = moves[next++];
      if (move.to !== undefined) walker.goTo(move.to, pose);
      else walker.request(move.step ?? 1, pose);
    }
    const out = walker.step(i === 0 ? 0 : 1 / FPS);
    const flipped = walker.state.turned !== turned;
    turned = walker.state.turned;
    if (flipped && out.position.z > NEAR_SILL_Z) spun = !spun;
    const x = spun ? -out.position.x : out.position.x;
    const z = spun ? 2 * TURN_CENTER_Z - out.position.z : out.position.z;
    const y = out.yaw + (spun ? Math.PI : 0);
    last = i === 0 ? y : last + wrapAngle(y - last);
    frames.push({
      t,
      x,
      y: out.position.y,
      z,
      yaw: last,
      pitch: out.pitch,
      roll: out.roll,
      bodyYaw: walker.state.yaw,
      bodyX: walker.state.x,
      bodyZ: walker.state.z,
      vx: walker.state.v.x,
      vz: walker.state.v.z,
      speed: Math.hypot(walker.state.v.x, walker.state.v.z),
      goal: walker.state.goal,
      noticed: walker.state.noticed,
      turned,
      flipped,
    });
    if (out.arrived !== null) {
      if (next >= moves.length) break;
      // 着いた所から、また歩き出す
      pose.position.copy(out.position);
      pose.velocity = { x: 0, z: 0 };
      pose.yaw = out.yaw;
      pose.pitch = out.pitch;
      pose.focus.copy(out.focus);
    }
  }
  return frames;
}
