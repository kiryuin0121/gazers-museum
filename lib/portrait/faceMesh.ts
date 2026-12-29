// MediaPipe の顔のランドマーク（478 点）の番号。画像の左側に写る目（本人の右目）を imageLeft とする。
// 点は [x, y] を並べた配列（px）で受け取る
export type FacePoints = Float32Array;

export const EYES = {
  imageLeft: {
    outer: 33,
    inner: 133,
    upper: [246, 161, 160, 159, 158, 157, 173],
    lower: [7, 163, 144, 145, 153, 154, 155],
    irisCenter: 468,
    irisEdge: [469, 470, 471, 472],
  },
  imageRight: {
    outer: 263,
    inner: 362,
    upper: [398, 384, 385, 386, 387, 388, 466],
    lower: [382, 381, 380, 374, 373, 390, 249],
    irisCenter: 473,
    irisEdge: [474, 475, 476, 477],
  },
} as const;

export type EyeSide = keyof typeof EYES;
export const EYE_SIDES: EyeSide[] = ["imageLeft", "imageRight"];

export const FACE = {
  noseTip: 1,
  forehead: 10,
  chin: 152,
  // 頬の端
  imageLeft: 234,
  imageRight: 454,
  mouthLeft: 61,
  mouthRight: 291,
  lipUpper: 13,
  lipLower: 14,
  noseLeft: 129,
  noseRight: 358,
  browLeft: 105,
  browRight: 334,
  jawLeft: 172,
  jawRight: 397,
} as const;

export function point(points: FacePoints, index: number): [number, number] {
  return [points[index * 2], points[index * 2 + 1]];
}

export function distance(points: FacePoints, a: number, b: number): number {
  return Math.hypot(
    points[a * 2] - points[b * 2],
    points[a * 2 + 1] - points[b * 2 + 1],
  );
}
