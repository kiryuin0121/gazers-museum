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

export function findIssue(
  faces: FacePoints[],
  size: { width: number; height: number },
  measured: { brightness: number; sharpness: number } | null,
): PhotoIssue | null {
  if (faces.length === 0) return "none";
  if (faces.length > 1) return "many";
  const p = faces[0];
  const faceHeight = distance(p, FACE.forehead, FACE.chin);
  // 顔の高さが 260px 無いと、目の形やほくろが写らない
  if (faceHeight < Math.max(260, size.height * 0.28)) return "far";
  // 近いほど、鼻が大きく輪郭が細く写る
  if (faceHeight > size.height * 0.62) return "near";
  const [fx, fy] = point(p, FACE.forehead);
  const [, cy] = point(p, FACE.chin);
  const [lx] = point(p, FACE.imageLeft);
  const [rx] = point(p, FACE.imageRight);
  const room = faceHeight * 0.12;
  if (
    fy < faceHeight * 0.2 ||
    cy > size.height - room ||
    lx < room ||
    rx > size.width - room
  )
    return "outside";
  const [nx] = point(p, FACE.noseTip);
  // 正面: 鼻の先が、顔の左右の端の真ん中にある
  if (Math.abs((nx - lx) / (rx - lx) - 0.5) > 0.12) return "turned";
  const [ax, ay] = point(p, EYES.imageLeft.outer);
  const [bx, by] = point(p, EYES.imageRight.outer);
  if (Math.abs(Math.atan2(by - ay, bx - ax)) > 0.17) return "tilted";
  // 目の細い人を「閉じている」にしないよう、ほとんど閉じたときだけ
  const open =
    distance(p, 159, 145) / distance(p, 33, 133) +
    distance(p, 386, 374) / distance(p, 263, 362);
  if (open / 2 < 0.11) return "closed";
  if (fx < 0) return "outside";
  if (!measured) return null;
  if (measured.brightness < 0.16) return "dark";
  if (measured.brightness > 0.9) return "bright";
  if (measured.sharpness < 0.022) return "blurry";
  return null;
}
