import type { Fit } from "./compose";
import type { EyeShape } from "./eyeLayers";
import { distance, EYE_SIDES, EYES, FACE, type FacePoints } from "./faceMesh";

// 展示する前の、端末での検査。見る目（サーバーの自動の判定）とは別に、数で測れることだけを確かめる。
// 落ちたら展示せずに、もう一度作るかを来館者に聞く

export type QualityReport = {
  // 頭部の外が原画と重なっているか
  alignment: { ok: boolean; residual: number; shiftPercent: number };
  // 顔の部分の大きさの比が、写真とどれだけ違うか（0.1 = 1 割）
  proportions: { ok: boolean; worst: string; ratios: Record<string, number> };
  // 目を動かせるだけの形が取れたか
  eyes: { ok: boolean; reason: string | null };
  ok: boolean;
};

// 顔の内側の比。写真は腕の長さの距離から広角で撮られ、輪郭や額は絵と写り方が違うので、
// 目・鼻・口の近くの、写り方の差が小さい比だけを使う。
// 似ているかは、サーバーの自動の判定が見て決めている。ここでは、顔のつくりが明らかに違う絵だけを落とす
const PROPORTIONS: {
  name: string;
  limit: number;
  measure: (p: FacePoints) => number;
}[] = (() => {
  const apart = (p: FacePoints) =>
    distance(p, EYES.imageLeft.irisCenter, EYES.imageRight.irisCenter);
  const eyeWidth = (p: FacePoints) =>
    EYE_SIDES.reduce(
      (sum, s) => sum + distance(p, EYES[s].outer, EYES[s].inner),
      0,
    ) / 2;
  const eyeOpen = (p: FacePoints) =>
    (distance(p, 159, 145) + distance(p, 386, 374)) / 2;
  return [
    { name: "目の幅", limit: 0.25, measure: (p) => eyeWidth(p) / apart(p) },
    // 目の開きは小さな値なので、わずかな描き方の差で大きく変わる
    { name: "目の開き", limit: 0.6, measure: (p) => eyeOpen(p) / eyeWidth(p) },
    {
      name: "鼻の幅",
      limit: 0.32,
      measure: (p) => distance(p, FACE.noseLeft, FACE.noseRight) / apart(p),
    },
    {
      name: "口の幅",
      limit: 0.32,
      measure: (p) => distance(p, FACE.mouthLeft, FACE.mouthRight) / apart(p),
    },
    {
      name: "鼻から顎",
      limit: 0.32,
      measure: (p) => distance(p, FACE.noseTip, FACE.chin) / apart(p),
    },
  ];
})();

export function compareProportions(photo: FacePoints, painted: FacePoints) {
  const ratios: Record<string, number> = {};
  let worst = "";
  let worstShare = 0;
  for (const { name, limit, measure } of PROPORTIONS) {
    const change = measure(painted) / measure(photo) - 1;
    ratios[name] = change;
    if (Math.abs(change) / limit > worstShare) {
      worstShare = Math.abs(change) / limit;
      worst = name;
    }
  }
  return { ok: worstShare <= 1, worst, ratios };
}

function checkAlignment(fit: Fit) {
  const shift = Math.hypot(fit.dx, fit.dy) + Math.abs(fit.scale - 1) / 2;
  return {
    ok: fit.residual < 0.04 && shift < 0.03 && Math.abs(fit.angle) < 0.03,
    residual: fit.residual,
    shiftPercent: shift * 100,
  };
}

function checkEyes(shapes: EyeShape[]) {
  for (const eye of shapes) {
    const { radiusX, radiusY } = eye.opening;
    if (radiusY / radiusX < 0.12)
      return { ok: false, reason: "目が閉じている" };
    if (Math.abs(eye.iris.x - eye.opening.x) > radiusX * 0.45)
      return { ok: false, reason: "視線が横を向いている" };
    if (eye.irisContrast < 0.01)
      return { ok: false, reason: "虹彩の縁が見つからない" };
  }
  const [a, b] = shapes.map((eye) => eye.iris.radius);
  if (Math.max(a, b) / Math.min(a, b) > 1.25)
    return { ok: false, reason: "両目の虹彩の大きさが違う" };
  return { ok: true, reason: null };
}

export function checkQuality(
  fit: Fit,
  photo: FacePoints,
  painted: FacePoints,
  shapes: EyeShape[],
): QualityReport {
  const alignment = checkAlignment(fit);
  const proportions = compareProportions(photo, painted);
  const eyes = checkEyes(shapes);
  return {
    alignment,
    proportions,
    eyes,
    ok: alignment.ok && proportions.ok && eyes.ok,
  };
}
