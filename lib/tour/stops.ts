import type { StandingView } from "@/components/canvas/StandingViewer";
import {
  STOP_ORDER,
  VISITOR_FRAME_ID,
  WALLS,
  wallRight,
} from "@/lib/galleryRoom";
import { type Painting, paintings } from "@/lib/paintings";
import { costumes } from "@/lib/portrait/costume";
import type { PlacedHanging } from "@/lib/roomLayout";
import type { VirtualSpot } from "@/shaders/virtualLight";

// 止まって鑑賞する作品（目が動く作品と、隣の部屋の絵）と、その前の鑑賞位置
export type TourStop = {
  id: string;
  // 立つ人の視点の基準（絵の中心と壁の向き、左右の部屋の広さ）
  frame: StandingView;
  // 鑑賞距離（壁から、cm）
  viewingDistance: number;
  // 立ち止まって眺めたあと、近寄って見る距離（cm）
  closeDistance: number;
  // 展示室の壁に沿って一周する座標（周長の座標、cm）での絵の中心。隣の部屋の絵は null
  perimeter: number | null;
  // 材質の中の光だけで照らす絵（本物の灯が無い、隣の部屋の絵）
  still: boolean;
  // 歩いて近づくとき、見つけた作品を視線からこの角度（ラジアン）より外へは外さない。縦長の画面では狭い
  holdAngle: number;
  // 視線が頭の向きより先へ動く角度の上限（ラジアン）。画面の外は見ない
  gazeAngle: number;
  // 作品を照らすスポットライト
  spot: VirtualSpot;
};

// 部屋の壁を、一周する順（奥 → 右 → 手前 → 左。どの壁でも、壁を向いて右へ進む向き）に並べた周長の座標。
// 各壁の左端（壁を向いて左）から測る
export const PERIMETER = (() => {
  let start = 0;
  const walls = WALLS.map((wall) => {
    const entry = { wall, start };
    start += wall.length;
    return entry;
  });
  return { walls, length: start };
})();

// 周長の座標の点（床の上の x、z）と、その壁の法線
export function perimeterPoint(p: number): {
  x: number;
  z: number;
  normal: [number, number];
} {
  const q = ((p % PERIMETER.length) + PERIMETER.length) % PERIMETER.length;
  const entry =
    PERIMETER.walls.find((w) => q < w.start + w.wall.length) ??
    PERIMETER.walls[PERIMETER.walls.length - 1];
  const { wall } = entry;
  const r = wallRight(wall);
  const t = q - entry.start - wall.length / 2;
  return {
    x: wall.center[0] + r[0] * t,
    z: wall.center[2] + r[2] * t,
    normal: [wall.normal[0], wall.normal[2]],
  };
}

// 立つ人の視点の縦の画角（Scene.tsx の Canvas の fov）
const STANDING_FOV_DEG = 55;
// 立つ人の視点で、絵に寄れる最短の距離（cm）
export const MIN_DISTANCE_CM = 100;
// 部屋の角を、画面の端からこの角度だけ外に置く
export const CORNER_MARGIN_DEG = 2;
// 近寄った後に、額縁の外形が縦の画角に占める割合
const CLOSE_FRAME_FILL = 0.9;
// 目が動かない絵の前で立ち止まるとき、額縁の外形が縦の画角に占める割合（モナリザの額縁と同じくらい）
const STILL_FRAME_FILL = 0.48;

// 高さ height の物が、縦の画角の fill の割合を占める距離（cm）
function distanceToFill(height: number, fill: number): number {
  return height / 2 / Math.tan(((STANDING_FOV_DEG / 2) * Math.PI) / 180) / fill;
}

// 描かれた両目の中点（絵の左上を原点とした 0〜1）
function faceCenter({ eyes, eyeRegion }: Painting): [number, number] {
  const { rect, width, height } = eyeRegion;
  const mean = (at: (eye: Painting["eyes"][number]) => number) =>
    eyes.reduce((sum, eye) => sum + at(eye), 0) / eyes.length;
  return [
    mean((eye) => rect.x + (eye.iris.x / width) * rect.width),
    mean((eye) => rect.y + (eye.iris.y / height) * rect.height),
  ];
}

// 絵の前から正面を向いたまま（toward: 角の側へ頭を回した角度、ラジアン）、部屋の角が画面に入らずに
// 下がれる距離（cm）。room は絵の中心から角まで
export function farthestInRoom(
  room: number,
  fovDeg: number,
  aspect: number,
  toward = 0,
): number {
  const rad = Math.PI / 180;
  const halfH = Math.atan(Math.tan((fovDeg / 2) * rad) * aspect);
  const angle = toward + halfH + CORNER_MARGIN_DEG * rad;
  return angle >= Math.PI / 2
    ? Number.POSITIVE_INFINITY
    : room / Math.tan(angle);
}

// 見つけた作品を外さない角度の上限（ラジアン）。頭の向きをならす分（lib/tour/heading.ts。約 10 度）だけ
// 外へずれるので、画面の横の画角の半分に対する割合から、その分を引いておく
const HOLD_ANGLE = (15 * Math.PI) / 180;
const HOLD_IN_VIEW = 0.8;
const HOLD_SLACK = (10 * Math.PI) / 180;
const GAZE_IN_VIEW = 0.5;

export function tourStops(
  placed: PlacedHanging[],
  // 画面の横 ÷ 縦（開いたときの値。途中で変えても、道筋は作り直さない）
  aspect: number,
): TourStop[] {
  const halfH = Math.atan(
    Math.tan((STANDING_FOV_DEG * Math.PI) / 360) * aspect,
  );
  const holdAngle = Math.min(
    HOLD_ANGLE,
    Math.max(0, halfH * HOLD_IN_VIEW - HOLD_SLACK),
  );
  return STOP_ORDER.map((id) => {
    const found = placed.find((p) => p.hanging.id === id);
    if (!found) throw new Error(`${id} が展示室にありません`);
    const isMonaLisa = id === "mona-lisa";
    const n = found.wall.normal;
    // 絵の面の中心。モナリザは段階 4 までの座標どおり原点
    const center: [number, number, number] = isMonaLisa
      ? [0, 0, 0]
      : [
          found.frameBack[0] + n[0],
          found.frameBack[1],
          found.frameBack[2] + n[2],
        ];
    // 鑑賞距離: 絵の対角線のおよそ 2.25 倍（モナリザで 2.1m。ユーザーが比較画像から選んだ）。
    // 小さい絵でも 1.2m までは下がる
    // 目が動かない絵は大きさがまちまちなので、額縁が占める高さで決める
    const size = found.hanging.sizeCm;
    const painting = paintings.find((p) => p.id === id);
    // 顔に寄って見る絵の、顔の中心。来館者の肖像は、絵が出来る前から仮装の原画の目の位置に寄る
    const faceAt = painting
      ? faceCenter(painting)
      : id === VISITOR_FRAME_ID
        ? [costumes[0].eyesAt.x, costumes[0].eyesAt.y]
        : null;
    // 縦長の画面でも、目が動かない絵の左右が切れない距離（目が動く絵は顔に寄るので、額縁の左右は切れてよい）
    const widthDistance = faceAt
      ? 0
      : distanceToFill(found.frameOuter.width / aspect, CLOSE_FRAME_FILL);
    // 絵の中心から、壁の左右の端（部屋の角）までの距離
    const sideRoomCm: [number, number] = [
      found.wall.length / 2 + found.hanging.along,
      found.wall.length / 2 - found.hanging.along,
    ];
    // 横長の画面では、部屋の角が入らない所まで近づく（遠くに着くと、立つ人の視点が前へ引き戻してしまう）
    const farthest = Math.max(
      MIN_DISTANCE_CM,
      farthestInRoom(Math.min(...sideRoomCm), STANDING_FOV_DEG, aspect),
    );
    const preferred = Math.max(
      120,
      faceAt
        ? Math.hypot(size.width, size.height) * 2.25
        : distanceToFill(found.frameOuter.height, STILL_FRAME_FILL),
      widthDistance,
    );
    const viewingDistance = Math.min(preferred, farthest);
    // 近寄る距離: 額縁の外形の高さが縦の画角の 9 割になる距離（額縁の端が画面の縁とちょうど
    // 重なると、偶然の切り取りに見えるため。2026-12-12 の構図の批評）。立つ人の視点の最短 100cm より寄らない
    const fitDistance = distanceToFill(
      found.frameOuter.height,
      CLOSE_FRAME_FILL,
    );
    const closeDistance = Math.min(
      viewingDistance,
      Math.max(MIN_DISTANCE_CM, fitDistance, widthDistance),
    );
    // 隣の部屋の壁は、展示室の周長の座標には無い
    const entry = PERIMETER.walls.find((w) => w.wall === found.wall);
    // 顔（描かれた両目の中点）の位置。近寄るとき、見る先を絵の中心から顔へ移す
    // （肖像画を見る人の視線は、目と顔に集まる）。絵の面の上で、見る人から見て右が正。目が動かない絵は絵の中心
    const [eyeU, eyeV] = faceAt ?? [0.5, 0.5];
    const right = (eyeU - 0.5) * size.width;
    const up = (0.5 - eyeV) * size.height;
    const face: [number, number, number] = [
      center[0] + Math.cos(found.yaw) * right,
      center[1] + up,
      center[2] - Math.sin(found.yaw) * right,
    ];
    return {
      id,
      frame: {
        center,
        yaw: found.yaw,
        face,
        sideRoomCm,
      },
      viewingDistance,
      closeDistance,
      perimeter: entry
        ? entry.start + found.wall.length / 2 + found.hanging.along
        : null,
      still: !painting,
      holdAngle,
      gazeAngle: halfH * GAZE_IN_VIEW,
      spot: found.spot,
    };
  });
}
