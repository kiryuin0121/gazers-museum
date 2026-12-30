import { Vector3 } from "three/webgpu";
import { FAR_SILL_Z, NEAR_SILL_Z, TURN_CENTER_Z } from "@/lib/nextRoom";
import { mod } from "./motion";
import type { TourStop } from "./stops";

// 展示室と隣の部屋を一周する順の目盛り。作品と敷居を、まっすぐ結んだ長さ（弧長 s、cm）で並べる。
// 歩く線そのものは、歩き出すたびに lib/tour/route.ts が引く
//
// 一続きの座標: 隣の部屋の奥の敷居の先は、部屋の真ん中を軸に 180° 回した展示室（lib/nextRoom.ts）。
// 一周すると、始めの作品を 180° 回した所に来る。歩く計算（速さ、頭の向き、ピント以外）はこの座標で行い、
// 画面に出す所で turnedAt の分だけ回して部屋の座標に直す

// 作品の位置にちょうど居るときの、弧長の誤差の幅（cm）
const AT_STOP_CM = 1e-3;

export type TourPath = {
  length: number;
  // 各作品の弧長（stops と同じ順に増える）
  stopS: number[];
  // 弧長 s の作品の、鑑賞位置（一続きの座標の、床の上の x、z）
  standAt(s: number, out?: Vector3): Vector3;
  // 弧長 s から direction の向きに、次の敷居までの距離（cm）と、その敷居の真ん中（一続きの座標）
  toSill(s: number, direction: number): number;
  sillAt(s: number, out?: Vector3): Vector3;
  // 弧長 s で、一続きの座標が部屋の座標から 180° 回っているか。隣の部屋の最後の作品の前を過ぎた所で入れ替わる
  turnedAt(s: number): boolean;
  // 弧長 s で、隣の部屋を回しておくか（奥の敷居を展示室の入口に重ねるか）
  roomTurnedAt(s: number): boolean;
};

// 隣の部屋の真ん中を軸に 180° 回す（2 回で元に戻る）
export function turnPoint(p: Vector3): Vector3 {
  return p.set(-p.x, p.y, 2 * TURN_CENTER_Z - p.z);
}

// 作品の鑑賞位置（部屋の座標）
function standOf({ frame, viewingDistance }: TourStop): Vector3 {
  const { center, yaw } = frame;
  return new Vector3(
    center[0] + Math.sin(yaw) * viewingDistance,
    0,
    center[2] + Math.cos(yaw) * viewingDistance,
  );
}

export function buildTourPath(stops: TourStop[]): TourPath {
  const stands = stops.map(standOf);
  const stopS: number[] = [];
  const sills: { s: number; at: Vector3 }[] = [];
  let s = 0;
  stops.forEach((stop, i) => {
    stopS.push(s);
    const next = stops[(i + 1) % stops.length];
    let from = stands[i];
    const inGallery = stop.perimeter !== null;
    if (inGallery !== (next.perimeter !== null)) {
      // 隣の部屋へ入るのは手前の敷居、出るのは奥の敷居
      const at = new Vector3(0, 0, inGallery ? NEAR_SILL_Z : FAR_SILL_Z);
      s += from.distanceTo(at);
      sills.push({ s, at });
      from = at;
    }
    const to = stands[(i + 1) % stops.length].clone();
    s += from.distanceTo(
      !inGallery && next.perimeter !== null ? turnPoint(to) : to,
    );
  });
  if (sills.length === 0) throw new Error("隣の部屋で止まる作品がありません");
  const length = s;
  // 隣の部屋の最後の作品の前で、座標が入れ替わる
  const turnS = stopS[stops.findLastIndex((stop) => stop.perimeter === null)];

  // 一周の中の s にある点を、何周目かに合わせて回す
  const pick = (
    points: { s: number; at: Vector3 }[],
    at: number,
    out: Vector3,
  ) => {
    const lap = Math.round((at - mod(at, length)) / length);
    let best = points[0];
    let near = Number.POSITIVE_INFINITY;
    let turns = lap;
    for (const point of points)
      for (const k of [lap - 1, lap, lap + 1]) {
        const d = Math.abs(point.s + k * length - at);
        if (d < near) {
          near = d;
          best = point;
          turns = k;
        }
      }
    out.copy(best.at);
    return mod(turns, 2) === 1 ? turnPoint(out) : out;
  };
  const standPoints = stopS.map((at, i) => ({ s: at, at: stands[i] }));

  return {
    length,
    stopS,
    standAt: (at, out = new Vector3()) => pick(standPoints, at, out),
    sillAt: (at, out = new Vector3()) => pick(sills, at, out),
    toSill: (at, direction) =>
      Math.min(...sills.map((sill) => mod((sill.s - at) * direction, length))),
    turnedAt: (at) =>
      mod(Math.ceil((at - turnS - AT_STOP_CM) / length), 2) === 1,
    roomTurnedAt: (at) =>
      mod(at - turnS - AT_STOP_CM, length) < stopS[0] + length - turnS,
  };
}
