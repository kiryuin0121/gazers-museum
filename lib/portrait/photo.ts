import { distance, EYES, FACE, type FacePoints, point } from "./faceMesh";
import { luminancePlane, type Plane, type Raster } from "./raster";

// 写真の条件。撮る前（カメラの映像）と、選んだ写真の両方に使う
export type PhotoIssue =
  | "none" // 顔が無い
  | "many"
  | "far"
  | "near"
  | "outside"
  | "turned"
  | "tilted"
  | "closed"
  | "dark"
  | "bright"
  | "blurry";

// 送る写真の大きさの上限（px）
export const PHOTO_SIZE = { width: 1024, height: 1280 };

type Box = { x: number; y: number; width: number; height: number };

// 送る範囲: 頭の全体と首が入る 4:5。背景に写った物は、なるべく送らない
export function photoCrop(
  points: FacePoints,
  width: number,
  height: number,
): Box {
  const faceHeight = distance(points, FACE.forehead, FACE.chin);
  const [fx, fy] = point(points, FACE.forehead);
  const [cx, cy] = point(points, FACE.chin);
  // 額の点から頭頂までと、横に広い髪・首が入る大きさ
  const h = Math.min(faceHeight * 2.5, height, width * 1.25);
  const w = h * 0.8;
  const left = (fx + cx) / 2 - w / 2;
  const top = (fy + cy) / 2 - h * 0.5;
  return {
    x: Math.max(0, Math.min(left, width - w)),
    y: Math.max(0, Math.min(top, height - h)),
    width: w,
    height: h,
  };
}

// 顔の中の明るさの平均と、細かさ（隣との差の二乗平均。ぶれ・ピンぼけで下がる）。
// face は、顔の範囲を幅 160px ほどに縮めた画像
export function measureFace(face: Raster) {
  const light: Plane = luminancePlane(face);
  let sum = 0;
  let detail = 0;
  let count = 0;
  const { width, height, data } = light;
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap =
        4 * data[i] -
        data[i - 1] -
        data[i + 1] -
        data[i - width] -
        data[i + width];
      sum += data[i];
      detail += lap * lap;
      count += 1;
    }
  const brightness = sum / count;
  return { brightness, sharpness: Math.sqrt(detail / count) / brightness };
}

// 写真の条件。guide: カメラで撮るときに、良い写真へ案内する条件。
// accept: これより悪いと描けない条件（選んだ写真、自分で撮ったとき、案内の条件がそろわないまま時間がたったとき）
const CONDITIONS = {
  guide: {
    // 顔の高さ（px）と、画面の高さに占める割合の下限・上限
    facePx: 200,
    far: 0.24,
    near: 0.66,
    // 顔のまわりの余白（顔の高さに対する割合）。上は髪の分
    top: 0.2,
    room: 0.1,
    // 鼻の先の、顔の真ん中からのずれ、頭の傾き（ラジアン）
    turned: 0.14,
    tilted: 0.2,
    // 目の開き。目の細い人や、笑った目を「閉じている」にしないよう、ほとんど閉じたときだけ
    open: 0.09,
    dark: 0.12,
    bright: 0.95,
    sharp: 0.018,
  },
  accept: {
    facePx: 140,
    far: 0,
    near: 0.95,
    top: 0.05,
    room: 0,
    turned: 0.22,
    tilted: 0.4,
    open: 0.05,
    dark: 0.05,
    bright: 0.99,
    sharp: 0.008,
  },
};
export type PhotoCondition = keyof typeof CONDITIONS;

const faceHeight = (p: FacePoints) => distance(p, FACE.forehead, FACE.chin);

// 描く人の顔（一番大きく写った顔）。同じくらい大きな顔がほかにもあれば、だれを描くか決められない
export function mainFace(faces: FacePoints[]): {
  points: FacePoints | null;
  others: boolean;
} {
  const [points, second] = [...faces].sort(
    (a, b) => faceHeight(b) - faceHeight(a),
  );
  return {
    points: points ?? null,
    others: !!second && faceHeight(second) > 0.6 * faceHeight(points),
  };
}

export function findIssue(
  faces: FacePoints[],
  size: { width: number; height: number },
  measured: { brightness: number; sharpness: number } | null,
  condition: PhotoCondition,
): PhotoIssue | null {
  const limit = CONDITIONS[condition];
  const { points: p, others } = mainFace(faces);
  if (!p) return "none";
  if (others) return "many";
  const height = faceHeight(p);
  // 顔が小さいと、目の形やほくろが写らない
  if (height < Math.max(limit.facePx, size.height * limit.far)) return "far";
  // 近いほど、鼻が大きく輪郭が細く写る
  if (height > size.height * limit.near) return "near";
  const [fx, fy] = point(p, FACE.forehead);
  const [, cy] = point(p, FACE.chin);
  const [lx] = point(p, FACE.imageLeft);
  const [rx] = point(p, FACE.imageRight);
  const room = height * limit.room;
  if (
    fx < 0 ||
    fy < height * limit.top ||
    cy > size.height - room ||
    lx < room ||
    rx > size.width - room
  )
    return "outside";
  const [nx] = point(p, FACE.noseTip);
  // 正面: 鼻の先が、顔の左右の端の真ん中にある
  if (Math.abs((nx - lx) / (rx - lx) - 0.5) > limit.turned) return "turned";
  const [ax, ay] = point(p, EYES.imageLeft.outer);
  const [bx, by] = point(p, EYES.imageRight.outer);
  if (Math.abs(Math.atan2(by - ay, bx - ax)) > limit.tilted) return "tilted";
  const open =
    distance(p, 159, 145) / distance(p, 33, 133) +
    distance(p, 386, 374) / distance(p, 263, 362);
  if (open / 2 < limit.open) return "closed";
  if (!measured) return null;
  if (measured.brightness < limit.dark) return "dark";
  if (measured.brightness > limit.bright) return "bright";
  if (measured.sharpness < limit.sharp) return "blurry";
  return null;
}
