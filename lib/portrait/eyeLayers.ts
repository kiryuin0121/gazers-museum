import {
  bezier,
  columnProfile,
  eyeXRange,
  type Point,
} from "@/lib/eyeLidCurves";
import type { EyeGeometry, EyeLayers, NormalizedRect } from "@/lib/paintings";
import {
  distance,
  EYE_SIDES,
  EYES,
  type EyeSide,
  type FacePoints,
  point,
} from "./faceMesh";
import {
  blur,
  clamp,
  luminancePlane,
  type Plane,
  plane,
  pullPush,
  type Raster,
  raster,
  smooth01,
} from "./raster";

// 来館者の絵の目元を、動かすための層に分ける。
// 層の形式と合成の順は tools/paintings/eye_layers.py・shaders/eyePainting.ts と同じで、既存の絵と同じシェーダーで動く。
// 既存の 3 枚は 1 枚ずつ手で線を引いて調整してあるが、ここでは顔の点から自動で決める。
// 本人らしさを崩さないための決まり:
//   - 描かれた位置では、元の絵と同じ色に戻る（correctionLayer）
//   - 動くのは虹彩とハイライトだけ。まつげ、二重の線、上まぶたの影は、まぶたに付けて動かさない
//   - 両目は同じ量だけ動かす。目の大きさと形は変えない

// 目の幅（目頭から目尻まで）を、この px にそろえて切り出す。
// シェーダーの幅の定数（まぶたの縁のぼけなど）が、この大きさの目で調整されているため
const EYE_WIDTH_PX = 208;
// 切り出しの余白（目の外側と、上下）
const MARGIN_X = 118;
const MARGIN_TOP = 170;
const MARGIN_BOTTOM = 150;

// アトラスの中の、層どうしの間の片側の余白。引いて見ると縮小版が読まれるので、数 px 外まで縁の色が要る
const ATLAS_PAD_PX = 8;
const IRIS_EDGE_PX = 7;
// 虹彩の色の外周で、白目と混ざった帯の幅
const LIMBUS_PX = 5;
const LID_BAND_PX = 14;
const LID_SKIN_PX = 34;
// 閉じた目で塗り替える、上まぶたの線より上の幅（中ほどで）
const LID_COVER_PX = 46;
// 閉じたまぶたの色を決めるときの、目の下の肌の重み（目の上の肌 = 1）
const BELOW_WEIGHT = 0.08;
// まぶたの手前の物を探す範囲（塗り替える範囲の外へ）と、上まぶたの線から離す幅（まつげを拾わない）
const FRONT_REACH_PX = 24;
const FRONT_GAP_PX = 9;
const IRIS_BLEND_PX = 6;
// 上まぶたの線を、描かれた縁に合わせて下げてよい量
const LID_SINK_MAX_PX = 12;
// 虹彩が上に動いてよい量。広いと、下に白目が出てにらんで見える
const GAZE_UP_PX = 12;
// 下まぶたの線を、虹彩の中心から半径の何倍より近づけないか
const LOWER_ARC = 0.8;
const HIGHLIGHT_FOLLOW = 0.55;
// 眼球の半径 ÷ 目の幅（人の目は幅 約 29mm、眼球の半径 12mm）
const EYEBALL_PER_WIDTH = 0.41;
// 目の幅に対する虹彩の半径の、ありうる範囲（虹彩の直径 11.7mm）
const IRIS_PER_WIDTH = { min: 0.165, max: 0.25 };

export type EyeCrop = {
  rect: NormalizedRect;
  width: number;
  height: number;
  // 絵の px から切り出しの px への倍率と、切り出しの左上（絵の px）
  scale: number;
  x: number;
  y: number;
};

// 目元の切り出しの範囲。points は絵の px
export function eyeCrop(
  points: FacePoints,
  painting: { width: number; height: number },
): EyeCrop {
  const corners = EYE_SIDES.flatMap((side) => [
    point(points, EYES[side].outer),
    point(points, EYES[side].inner),
  ]);
  const width =
    EYE_SIDES.reduce(
      (sum, side) => sum + distance(points, EYES[side].outer, EYES[side].inner),
      0,
    ) / 2;
  const scale = EYE_WIDTH_PX / width;
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  const x = Math.min(...xs) - MARGIN_X / scale;
  const y = Math.min(...ys) - MARGIN_TOP / scale;
  const w = Math.ceil((Math.max(...xs) + MARGIN_X / scale - x) * scale);
  const h = Math.ceil((Math.max(...ys) + MARGIN_BOTTOM / scale - y) * scale);
  return {
    rect: {
      x: x / painting.width,
      y: y / painting.height,
      width: w / scale / painting.width,
      height: h / scale / painting.height,
    },
    width: w,
    height: h,
    scale,
    x,
    y,
  };
}

export function readCrop(
  crop: EyeCrop,
  read: (x: number, y: number, out: Float32Array, at: number) => void,
): Raster {
  const out = raster(crop.width, crop.height, 3);
  for (let y = 0; y < crop.height; y++)
    for (let x = 0; x < crop.width; x++)
      read(
        crop.x + (x + 0.5) / crop.scale - 0.5,
        crop.y + (y + 0.5) / crop.scale - 0.5,
        out.data,
        (y * crop.width + x) * 3,
      );
  return out;
}

type Lids = NonNullable<EyeGeometry["lids"]>;

export type EyeShape = {
  side: EyeSide;
  iris: { x: number; y: number; radius: number };
  opening: { x: number; y: number; radiusX: number; radiusY: number };
  lids: Lids;
  // 列ごとの線の y（目の外は null）
  upper: (number | null)[];
  lower: (number | null)[];
  closed: (number | null)[];
  // 上まぶたの線を、描かれた縁に合わせて下げた量（px）
  sink: number;
  // 虹彩の縁のはっきりしている度合い（自動の判定に使う）
  irisContrast: number;
};

// 端の 2 点を固定した 3 次ベジェの、内側の制御点 2 つを最小二乗で求める
function fitLid(a: Point, b: Point, inside: Point[]): Point[] {
  const all = [a, ...inside, b];
  const lengths = [0];
  for (let i = 1; i < all.length; i++)
    lengths.push(
      lengths[i - 1] +
        Math.hypot(all[i][0] - all[i - 1][0], all[i][1] - all[i - 1][1]),
    );
  const total = lengths[lengths.length - 1];
  let ts = lengths.map((l) => l / total);
  let c1: Point = a;
  let c2: Point = b;
  // 点がカーブのどこに当たるか（t）を直しながら、数回解き直す
  for (let round = 0; round < 6; round++) {
    let m11 = 0;
    let m12 = 0;
    let m22 = 0;
    const r1 = [0, 0];
    const r2 = [0, 0];
    all.forEach((p, i) => {
      const t = ts[i];
      const k1 = 3 * (1 - t) ** 2 * t;
      const k2 = 3 * (1 - t) * t * t;
      m11 += k1 * k1;
      m12 += k1 * k2;
      m22 += k2 * k2;
      for (const d of [0, 1]) {
        const rest = p[d] - (1 - t) ** 3 * a[d] - t ** 3 * b[d];
        r1[d] += k1 * rest;
        r2[d] += k2 * rest;
      }
    });
    const det = m11 * m22 - m12 * m12;
    c1 = [0, 1].map((d) => (m22 * r1[d] - m12 * r2[d]) / det);
    c2 = [0, 1].map((d) => (m11 * r2[d] - m12 * r1[d]) / det);
    const curve = bezier(a, c1, c2, b, 200);
    ts = all.map((p, i) => {
      if (i === 0) return 0;
      if (i === all.length - 1) return 1;
      let best = 0;
      let bestDistance = Number.POSITIVE_INFINITY;
      curve.forEach((q, k) => {
        const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (d < bestDistance) {
          bestDistance = d;
          best = k / (curve.length - 1);
        }
      });
      return best;
    });
  }
  return [c1, c2];
}

// 虹彩の円を、明るさが内から外へ最も変わる位置に合わせ直す（顔の点は絵では数 px ずれる）。
// 上下はまぶたに隠れるので、見えている左右の弧だけを使う
function refineIris(
  light: Plane,
  start: { x: number; y: number; radius: number },
  eyeWidth: number,
  open: (x: number, y: number) => boolean,
) {
  const angles: [number, number][] = [];
  for (let deg = -50; deg <= 50; deg += 4)
    for (const base of [0, 180]) {
      const rad = ((base + deg) * Math.PI) / 180;
      angles.push([Math.cos(rad), Math.sin(rad)]);
    }
  const { width, height, data } = light;
  const at = (x: number, y: number) =>
    data[
      clamp(Math.round(y), 0, height - 1) * width +
        clamp(Math.round(x), 0, width - 1)
    ];
  const score = (x: number, y: number, r: number) => {
    // 左右の弧を別々に平均し、弱い側も効かせる（片側の強い縁だけに引っ張られない）
    const sums = [0, 0];
    const counts = [0, 0];
    for (const [cx, cy] of angles) {
      const px = x + cx * r;
      const py = y + cy * r;
      if (!open(px, py)) continue;
      const step =
        (at(px + cx * 5, py + cy * 5) +
          at(px + cx * 3, py + cy * 3) -
          at(px - cx * 3, py - cy * 3) -
          at(px - cx * 5, py - cy * 5)) /
        2;
      const s = cx < 0 ? 0 : 1;
      sums[s] += clamp(step, -0.05, 0.35);
      counts[s] += 1;
    }
    if (counts[0] < 3 || counts[1] < 3) return -1;
    const left = sums[0] / counts[0];
    const right = sums[1] / counts[1];
    return 0.7 * (left + right) * 0.5 + 0.3 * Math.min(left, right);
  };
  let best = { ...start, value: -1 };
  const reach = start.radius * 0.3;
  const lo = Math.max(start.radius * 0.8, eyeWidth * IRIS_PER_WIDTH.min);
  const hi = Math.min(start.radius * 1.2, eyeWidth * IRIS_PER_WIDTH.max);
  for (const pass of [2, 0.5]) {
    const c = pass === 2 ? start : best;
    const span = pass === 2 ? reach : 2;
    const from = pass === 2 ? lo : Math.max(lo, best.radius - 2);
    const to = pass === 2 ? hi : Math.min(hi, best.radius + 2);
    let next = best;
    for (let r = from; r <= to + 1e-6; r += pass)
      for (let dy = -span * 0.6; dy <= span * 0.6 + 1e-6; dy += pass)
        for (let dx = -span; dx <= span + 1e-6; dx += pass) {
          // 顔の点から離れるほど、わずかに不利にする
          const away =
            Math.hypot(c.x + dx - start.x, c.y + dy - start.y) / start.radius;
          const value =
            score(c.x + dx, c.y + dy, r) -
            0.03 * away -
            0.04 * Math.abs(r / start.radius - 1);
          if (value > next.value)
            next = { x: c.x + dx, y: c.y + dy, radius: r, value };
        }
    best = next;
  }
  return best;
}

// 虹彩の上で、上まぶたの線から何 px 下までまぶたの肌が続いているか（線が合っていれば 0）
function lidSink(
  light: Plane,
  upper: (number | null)[],
  iris: { x: number; y: number; radius: number },
): number {
  const at = (x: number, y: number) =>
    light.data[clamp(Math.round(y), 0, light.height - 1) * light.width + x];
  const inside: number[] = [];
  for (let y = -0.3; y <= 0.5; y += 0.1)
    for (let x = -0.5; x <= 0.5; x += 0.1)
      inside.push(
        at(Math.round(iris.x + x * iris.radius), iris.y + y * iris.radius),
      );
  const dark = median(inside);
  const depths: number[] = [];
  const reach = Math.round(iris.radius * 0.65);
  for (let x = Math.round(iris.x) - reach; x <= iris.x + reach; x++) {
    const u = upper[x];
    if (u === undefined || u === null) continue;
    // 線のすぐ上の肌。肌と虹彩の明るさが近い列（髪や影の掛かった所）は使わない
    const skin = median([3, 5, 7, 9, 11].map((d) => at(x, u - d)));
    if (skin - dark < 0.06) continue;
    const edge = dark + (skin - dark) * 0.5;
    let depth = 0;
    while (depth < LID_SINK_MAX_PX && at(x, u + depth) > edge) depth++;
    depths.push(depth);
  }
  return depths.length < reach * 0.6 ? 0 : median(depths);
}

export function eyeShape(
  image: Raster,
  points: FacePoints,
  crop: EyeCrop,
  side: EyeSide,
): EyeShape {
  const at = (index: number): Point => {
    const [x, y] = point(points, index);
    return [(x - crop.x) * crop.scale, (y - crop.y) * crop.scale];
  };
  const mesh = EYES[side];
  const left = at(side === "imageLeft" ? mesh.outer : mesh.inner);
  const right = at(side === "imageLeft" ? mesh.inner : mesh.outer);
  const corners = [left, right];
  const upperPoints = mesh.upper.map(at);
  const lowerPoints = mesh.lower.map(at);
  const upperControl = fitLid(left, right, upperPoints);
  const lowerControl = fitLid(left, right, lowerPoints);
  // 閉じた線は、下まぶたの線の 1px 下（閉じたまぶたの縁が、下まぶたに重なる）
  const lids: Lids = {
    corners,
    upper: upperControl,
    lower: lowerControl,
    closed: lowerControl.map(([x, y]) => [x, y + 1]),
  };
  const lower = columnProfile(lids, "lower", crop.width);
  const closed = columnProfile(lids, "closed", crop.width);

  const eyeWidth = right[0] - left[0];
  const [cx, cy] = at(mesh.irisCenter);
  const radius =
    mesh.irisEdge.reduce((sum, i) => {
      const [x, y] = at(i);
      return sum + Math.hypot(x - cx, y - cy);
    }, 0) / mesh.irisEdge.length;
  // 顔の点の上まぶたが、描かれた縁より高いことがある。まぶたの肌が虹彩の色に混ざり、虹彩がまぶたの上へはみ出すので、下げて合わせる
  const light = luminancePlane(blur(image, 1.2));
  const sink = lidSink(light, columnProfile(lids, "upper", crop.width), {
    x: cx,
    y: cy,
    radius,
  });
  // 3 次ベジェの真ん中は、内側の 2 点を動かした量の 3/4 だけ動く
  lids.upper = lids.upper.map(([x, y]) => [x, y + sink / 0.75]);
  const upper = columnProfile(lids, "upper", crop.width);
  const open = (x: number, y: number) => {
    const column = clamp(Math.round(x), 0, crop.width - 1);
    const u = upper[column];
    const l = lower[column];
    return u !== null && l !== null && y > u + 3 && y < l - 2;
  };
  const found = refineIris(light, { x: cx, y: cy, radius }, eyeWidth, open);
  const iris =
    found.value > 0.02
      ? { x: found.x, y: found.y, radius: found.radius }
      : {
          x: cx,
          y: cy,
          radius: clamp(
            radius,
            eyeWidth * IRIS_PER_WIDTH.min,
            eyeWidth * IRIS_PER_WIDTH.max,
          ),
        };
  let gap = 0;
  for (let x = 0; x < crop.width; x++) {
    const u = upper[x];
    const l = lower[x];
    if (u !== null && l !== null) gap = Math.max(gap, l - u);
  }
  const mid = clamp(Math.round((left[0] + right[0]) / 2), 0, crop.width - 1);
  return {
    side,
    sink,
    iris,
    opening: {
      x: (left[0] + right[0]) / 2,
      y: ((upper[mid] ?? cy) + (lower[mid] ?? cy)) / 2,
      radiusX: eyeWidth / 2,
      radiusY: gap / 2,
    },
    lids,
    upper,
    lower,
    closed,
    irisContrast: found.value,
  };
}

const luminance = (d: ArrayLike<number>, i: number) =>
  0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[sorted.length >> 1];
}

// 上まぶたが眼球に落とす影: まぶたの線からの深さごとの、白目の明るさの比（奥 = 1）
const SHADE_DEPTH = 26;
function lidShade(image: Raster, eye: EyeShape): Float32Array {
  const samples: number[][] = Array.from({ length: SHADE_DEPTH }, () => []);
  const [x0, x1] = [eye.lids.corners[0][0] + 14, eye.lids.corners[1][0] - 14];
  for (let x = Math.ceil(x0); x < x1; x++) {
    const u = eye.upper[x];
    const l = eye.lower[x];
    if (u === null || l === null || l - u < 16) continue;
    if (Math.abs(x - eye.iris.x) < eye.iris.radius + IRIS_EDGE_PX + 4) continue;
    // 列ごとに、奥（影の外）の明るさで割ってから集める
    const deep: number[] = [];
    for (let d = 14; d < l - u - 4; d++)
      deep.push(
        luminance(image.data, (Math.round(u + d) * image.width + x) * 3),
      );
    if (deep.length < 3) continue;
    const reference = median(deep);
    for (let d = 0; d < SHADE_DEPTH && d < l - u - 4; d++)
      samples[d].push(
        luminance(image.data, (Math.round(u + d) * image.width + x) * 3) /
          Math.max(reference, 0.05),
      );
  }
  const out = new Float32Array(SHADE_DEPTH + 1).fill(1);
  let floor = 0;
  for (let d = 0; d < SHADE_DEPTH; d++) {
    // 白目がほとんど見えない目では、よくある影の形を使う
    const usual = 1 - 0.42 * Math.exp(-d / 7);
    const measured = samples[d].length > 12 ? median(samples[d]) : usual;
    // 影は下へ向かって明るくなる。まつげの線の濃さまでは影に入れない
    floor = Math.max(floor, clamp(measured * 0.7 + usual * 0.3, 0.5, 1));
    out[d] = floor;
  }
  return out;
}

export type BuiltEyeLayers = {
  eyes: EyeGeometry[];
  // 画像の層（名前は EyeLayers と同じ）
  images: Record<
    | "under"
    | "ratio"
    | "strong"
    | "scratch"
    | "lidRatio"
    | "low"
    | "lidClosed"
    | "atlas",
    Raster
  >;
  settings: Omit<
    EyeLayers,
    | "under"
    | "ratio"
    | "strong"
    | "scratch"
    | "lidRatio"
    | "low"
    | "lidClosed"
    | "atlas"
  >;
  eyeballRadiusPx: number;
  gazeRangeY: { up: number; down: number };
};

export function buildEyeLayers(
  image: Raster,
  shapes: EyeShape[],
): BuiltEyeLayers {
  const { width, height } = image;
  const count = width * height;
  const index = (x: number, y: number) => y * width + x;

  // 絵の具の粒（細かい明暗の比）。目の下の頬から、位置をずらして写す
  const soft = blur(image, 3);
  const grain = (x: number, y: number, strength: number) => {
    let lowest = 0;
    for (const eye of shapes) {
      const l = eye.lower[clamp(x, 0, width - 1)];
      if (l !== null) lowest = l;
    }
    const top = Math.min(height - 40, Math.round(lowest) + 22);
    const span = Math.max(8, height - 8 - top);
    // 端で折り返して、継ぎ目の無い面にする
    const phase = Math.abs(((y % (span * 2)) + span * 2) % (span * 2));
    const yy = top + (phase < span ? phase : span * 2 - 1 - phase);
    const i = index(clamp(x, 0, width - 1), clamp(yy, 0, height - 1)) * 3;
    const ratio =
      luminance(image.data, i) / Math.max(luminance(soft.data, i), 0.02);
    return 1 + (clamp(ratio, 0.88, 1.12) - 1) * strength;
  };

  // 合成の途中の層
  const shade = plane(width, height, 1);
  const fill = plane(width, height, 0);
  const openness = plane(width, height, 0);
  const scleraWeight = plane(width, height, 0);
  const shades = shapes.map((eye) => lidShade(image, eye));
  const highest = plane(width, height, 0);

  shapes.forEach((eye, e) => {
    const [x0, x1] = eyeXRange({ lids: eye.lids } as EyeGeometry);
    const outer = eye.iris.radius + IRIS_EDGE_PX;
    for (
      let x = Math.max(0, Math.floor(x0));
      x <= Math.min(width - 1, x1);
      x++
    ) {
      const u = eye.upper[x];
      const l = eye.lower[x];
      if (u === null || l === null) continue;
      for (
        let y = Math.max(0, Math.floor(u) - 4);
        y < Math.min(height, l + 6);
        y++
      ) {
        const i = index(x, y);
        const depth = y - u;
        const d0 = clamp(Math.floor(depth), 0, SHADE_DEPTH - 1);
        const t = clamp(depth - d0, 0, 1);
        const s = shades[e][d0] * (1 - t) + shades[e][d0 + 1] * t;
        // 線より上は影を掛けない（まぶたの肌は、描かれたまま）
        shade.data[i] = 1 + (s - 1) * smooth01((depth + 3) / 4);
        openness.data[i] =
          smooth01((depth + 1) / 4) * smooth01((l - y + 1.5) / 4);
        const d = Math.hypot(x - eye.iris.x, y - eye.iris.y);
        // 虹彩を消して白目で埋める所
        fill.data[i] = smooth01((outer + 7 - d) / 6) * openness.data[i];
        // 白目の色を取ってよい所: 虹彩・まぶたの線・目頭の赤い所から離れた所
        const fromCorner = Math.min(x - x0, x1 - x);
        if (d > outer + 5 && depth > 5 && l - y > 4 && fromCorner > 16)
          scleraWeight.data[i] = 1;
      }
    }
  });

  // 影の層の値は、元の絵より暗くしない（割ったときに 1 を超えて白飛びするため）
  for (let i = 0; i < count; i++) {
    const m = Math.max(
      image.data[i * 3],
      image.data[i * 3 + 1],
      image.data[i * 3 + 2],
    );
    highest.data[i] = m;
    if (shade.data[i] < 1) shade.data[i] = Math.max(shade.data[i], m / 0.98);
  }

  // 影を除いた白目の色を、虹彩のあった所へなめらかに広げる。目ごとに別々に埋める
  const flat = raster(width, height, 3);
  for (let i = 0; i < count; i++)
    for (let c = 0; c < 3; c++)
      flat.data[i * 3 + c] = image.data[i * 3 + c] / shade.data[i];
  const scleraFilled = raster(width, height, 3);
  for (const eye of shapes) {
    const weight = plane(width, height);
    const [x0, x1] = [eye.lids.corners[0][0], eye.lids.corners[1][0]];
    const picked: { l: number; i: number }[] = [];
    for (let y = 0; y < height; y++)
      for (let x = Math.ceil(x0); x < x1; x++) {
        const i = index(x, y);
        if (scleraWeight.data[i] > 0)
          picked.push({ l: luminance(flat.data, i * 3), i });
      }
    // まつげ・目頭・まぶたの縁は、白目より暗いか赤い。明るく、色みの薄い画素だけを白目の色に使う
    // （すべての平均だと、埋めた所が肌の色に寄り、虹彩が動いた跡が茶色く残る）
    const paleness = (i: number) => {
      const [r, g, b] = [0, 1, 2].map((c) => flat.data[i * 3 + c]);
      return luminance(flat.data, i * 3) - 0.6 * (Math.max(r, g, b) - b);
    };
    for (const p of picked) p.l = paleness(p.i);
    // 虹彩の左右を別々に選ぶ（光の当たる側だけに偏らない）
    for (const left of [true, false]) {
      const side = picked.filter((p) => p.i % width < eye.iris.x === left);
      side.sort((a, b) => b.l - a.l);
      for (const p of side.slice(0, Math.ceil(side.length * 0.35)))
        weight.data[p.i] = 1;
    }
    const own = pullPush(flat, weight);
    for (let y = 0; y < height; y++)
      for (
        let x = Math.max(0, Math.floor(x0));
        x < Math.min(width, x1 + 1);
        x++
      ) {
        const i = index(x, y) * 3;
        for (let c = 0; c < 3; c++) scleraFilled.data[i + c] = own.data[i + c];
      }
  }

  const under = raster(width, height, 3);
  const ratio = raster(width, height, 3, 0.5);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = index(x, y);
      const f = fill.data[i];
      for (let c = 0; c < 3; c++)
        under.data[i * 3 + c] = clamp(
          flat.data[i * 3 + c] * (1 - f) + scleraFilled.data[i * 3 + c] * f,
          0,
          1,
        );
      if (f > 0) {
        const g = 1 + (grain(x, y, 0.6) - 1) * f;
        for (let c = 0; c < 3; c++) ratio.data[i * 3 + c] = g / 2;
      }
    }

  const pieces = shapes.map((eye) => irisPieces(flat, eye));
  const lidLayers = closedLids(image, shapes, grain);

  // 描かれた位置の合成（シェーダーと同じ順）と、元の絵との比
  const atlasParts: { image: Raster; at: number[] }[] = [];
  const eyes: EyeGeometry[] = shapes.map((eye, e) => {
    const { iris, highlight, origin, size } = pieces[e];
    const margin = 6;
    const box = size + margin * 2;
    const ox = origin.x - margin;
    const oy = origin.y - margin;
    const correction = raster(box, box, 4, 0.5);
    for (let y = 0; y < box; y++)
      for (let x = 0; x < box; x++) {
        const px = ox + x;
        const py = oy + y;
        const o = (y * box + x) * 4;
        correction.data[o + 3] = 1;
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        const i = index(px, py);
        const u = eye.upper[px];
        const l = eye.lower[px];
        const k = shade.data[i];
        const visible =
          u === null || l === null
            ? 0
            : smooth01((py - u) / slopeSoft(eye.upper, px, 6) + 0.5) *
              smooth01((l - py) / slopeSoft(eye.lower, px, 8) + 0.5);
        const edge = Math.min(x, y, box - 1 - x, box - 1 - y);
        const fade = smooth01(edge / margin);
        for (let c = 0; c < 3; c++) {
          let value = under.data[i * 3 + c] * ratio.data[i * 3 + c] * 2 * k;
          const lx = px - origin.x;
          const ly = py - origin.y;
          if (lx >= 0 && ly >= 0 && lx < size && ly < size) {
            const j = (ly * size + lx) * 4;
            const a = iris.data[j + 3] * visible;
            value = value * (1 - a) + iris.data[j + c] * k * a;
          }
          if (highlight) {
            const hx = px - highlight.x;
            const hy = py - highlight.y;
            if (
              hx >= 0 &&
              hy >= 0 &&
              hx < highlight.size &&
              hy < highlight.size
            ) {
              const j = (hy * highlight.size + hx) * 4;
              const a = highlight.image.data[j + 3] * visible;
              value = value * (1 - a) + highlight.image.data[j + c] * k * a;
            }
          }
          const wanted = image.data[i * 3 + c] / Math.max(value, 0.004);
          correction.data[o + c] = clamp((1 + (wanted - 1) * fade) / 2, 0, 1);
        }
      }
    const place = (part: Raster) => {
      const x = atlasParts.reduce(
        (sum, p) => sum + p.image.width + ATLAS_PAD_PX * 2,
        ATLAS_PAD_PX,
      );
      atlasParts.push({ image: part, at: [x, ATLAS_PAD_PX] });
      return [x, ATLAS_PAD_PX];
    };
    return {
      side: eye.side,
      iris: eye.iris,
      opening: eye.opening,
      lids: eye.lids,
      irisLayer: {
        ...origin,
        size,
        shape: [eye.iris.x - origin.x, eye.iris.y - origin.y, eye.iris.radius],
        atlas: place(iris),
      },
      ...(highlight
        ? {
            highlightLayer: {
              x: highlight.x,
              y: highlight.y,
              size: highlight.size,
              atlas: place(highlight.image),
            },
          }
        : {}),
      correctionLayer: { x: ox, y: oy, size: box, atlas: place(correction) },
      safeRange: safeRange(eye),
    };
  });

  const strong = raster(width, height, 3, 0.5);
  for (let i = 0; i < count; i++) {
    strong.data[i * 3 + 1] = shade.data[i];
    strong.data[i * 3 + 2] = shade.data[i];
  }
  const eyeWidth =
    shapes.reduce((sum, eye) => sum + eye.opening.radiusX, 0) *
    (2 / shapes.length);
  return {
    eyes,
    images: {
      under,
      ratio,
      strong,
      // まぶたより手前にある前髪と眼鏡の枠。表面に固定の層なので、まぶたが下りても上に残る
      scratch: lidLayers.front,
      lidRatio: raster(4, 4, 3, 0.5),
      low: lidLayers.skin,
      lidClosed: lidLayers.closed,
      atlas: packAtlas(atlasParts),
    },
    settings: {
      lidBandPx: LID_BAND_PX,
      lidSkinPx: LID_SKIN_PX,
      lidEdgeInsetPx: 1,
      lidEdgeSoftPx: 4,
      lidRoundShade: 0.06,
      visibleSoftTopPx: 6,
      visibleSoftBottomPx: 8,
      highlightFollow: HIGHLIGHT_FOLLOW,
      irisEdgePx: IRIS_EDGE_PX,
      irisShapeBlendPx: IRIS_BLEND_PX,
      correctionLidFade: 0.25,
      lidRatioDamp: 0,
      lidClosedAmount: 1,
      lidClosedDetail: 1,
      lidCloseByLerp: 1,
      lidShadeLayer: 1,
      visibleSlopeAware: 1,
    },
    eyeballRadiusPx: eyeWidth * EYEBALL_PER_WIDTH,
    gazeRangeY: verticalRange(shapes),
  };
}

// 縁のぼけの幅を、線に直角な向きでそろえる（shaders/eyePainting.ts の slopeScale と同じ式）
function slopeSoft(line: (number | null)[], x: number, px: number): number {
  const a = line[clamp(x - 2, 0, line.length - 1)];
  const b = line[clamp(x + 2, 0, line.length - 1)];
  const slope = a === null || b === null ? 0 : clamp((b - a) * 0.25, -6, 6);
  return px * Math.sqrt(1 + slope * slope);
}

// 虹彩の中心が動いてよい横の範囲: 目の開きが十分にある所で、虹彩が目頭・目尻に食い込まない所
function safeRange(eye: EyeShape) {
  let widest = 0;
  eye.upper.forEach((u, x) => {
    const l = eye.lower[x];
    if (u !== null && l !== null) widest = Math.max(widest, l - u);
  });
  let minX = eye.iris.x;
  let maxX = eye.iris.x;
  eye.upper.forEach((u, x) => {
    const l = eye.lower[x];
    if (u === null || l === null || l - u < widest * 0.7) return;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
  });
  const [x0, x1] = [eye.lids.corners[0][0], eye.lids.corners[1][0]];
  const keep = eye.iris.radius * 1.05;
  return {
    minX: Math.min(eye.iris.x, Math.max(minX, x0 + keep)),
    maxX: Math.max(eye.iris.x, Math.min(maxX, x1 - keep)),
  };
}

type Pieces = {
  iris: Raster;
  origin: { x: number; y: number };
  size: number;
  highlight: { image: Raster; x: number; y: number; size: number } | null;
};

// 虹彩が描かれた位置から上下に動いてよい量。下へは、虹彩の下の弧が下まぶたの上に残る所まで
// （下げすぎると、上下をまぶたに切られて四角く見える）。両目は狭い方にそろえる
function verticalRange(shapes: EyeShape[]) {
  const down = Math.min(
    ...shapes.map((eye) => {
      const { x, y, radius } = eye.iris;
      const lid = eye.lower[Math.round(x)] ?? y + radius;
      return lid - y - radius * LOWER_ARC;
    }),
  );
  return { up: GAZE_UP_PX, down: clamp(down, 3, GAZE_UP_PX) };
}

// 虹彩とハイライトの層。まぶたに隠れた所は、同じ半径の見えている所から描き足して丸くする
function irisPieces(flat: Raster, eye: EyeShape): Pieces {
  const { x: cx, y: cy, radius: r } = eye.iris;
  const outer = r + IRIS_EDGE_PX * 1.4;
  const half = Math.ceil(outer) + 1;
  const size = half * 2 + 1;
  const origin = { x: Math.round(cx) - half, y: Math.round(cy) - half };
  const { width, height } = flat;
  const pixel = (x: number, y: number) =>
    (clamp(y, 0, height - 1) * width + clamp(x, 0, width - 1)) * 3;
  const seen = (x: number, y: number) => {
    const u = eye.upper[clamp(x, 0, width - 1)];
    const l = eye.lower[clamp(x, 0, width - 1)];
    return u !== null && l !== null && y > u + 5 && y < l - 4;
  };

  // ハイライト: 虹彩の内側の、周りよりはっきり明るい、ひとつながりの点
  const inside: number[] = [];
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const px = origin.x + x;
      const py = origin.y + y;
      if (Math.hypot(px - cx, py - cy) < r * 0.85 && seen(px, py))
        inside.push(luminance(flat.data, pixel(px, py)));
    }
  const base = median(inside);
  const threshold = base + Math.max(0.12, base * 0.6);
  const spot = findSpot(flat, eye, threshold, seen, pixel);

  // 虹彩の色。ハイライトの所は、周りの色で埋めておく
  const color = raster(size, size, 3);
  const known = plane(size, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const px = origin.x + x;
      const py = origin.y + y;
      const i = pixel(px, py);
      for (let c = 0; c < 3; c++)
        color.data[(y * size + x) * 3 + c] = flat.data[i + c];
      const d = Math.hypot(px - cx, py - cy);
      const inSpot =
        spot && Math.hypot(px - spot.x, py - spot.y) < spot.radius + 3;
      if (d < r - LIMBUS_PX && seen(px, py) && !inSpot)
        known.data[y * size + x] = 1;
    }

  // 同じ半径の輪ごとの中央の色（虹彩の明暗は、主に中心からの距離で決まる）
  const rings = Math.ceil(r) + 1;
  const profile = new Float32Array(rings * 3).fill(Number.NaN);
  for (let k = 0; k < rings; k++) {
    const values: number[][] = [[], [], []];
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        if (known.data[y * size + x] === 0) continue;
        const d = Math.hypot(origin.x + x - cx, origin.y + y - cy);
        if (Math.abs(d - k) > 1.5) continue;
        for (let c = 0; c < 3; c++)
          values[c].push(color.data[(y * size + x) * 3 + c]);
      }
    if (values[0].length >= 4)
      for (let c = 0; c < 3; c++) profile[k * 3 + c] = median(values[c]);
  }
  // 値の無い輪は、近い輪の値にする
  for (let pass = 0; pass < rings; pass++)
    for (let k = 0; k < rings; k++) {
      if (!Number.isNaN(profile[k * 3])) continue;
      for (const n of [k - 1, k + 1])
        if (n >= 0 && n < rings && !Number.isNaN(profile[n * 3])) {
          for (let c = 0; c < 3; c++) profile[k * 3 + c] = profile[n * 3 + c];
          break;
        }
    }

  const filled = raster(size, size, 3);
  const trust = plane(size, size);
  for (let i = 0; i < trust.data.length; i++) trust.data[i] = known.data[i];
  // 見えている所から数 px で、輪の色へなだらかに移す
  const near = blur({ ...trust, channels: 1 }, 2.5);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const d = Math.hypot(origin.x + x - cx, origin.y + y - cy);
      const kk = clamp(d, 0, r - LIMBUS_PX);
      const k0 = Math.min(Math.floor(kk), rings - 2);
      const t = kk - k0;
      const ring = [0, 1, 2].map(
        (c) => profile[k0 * 3 + c] * (1 - t) + profile[(k0 + 1) * 3 + c] * t,
      );
      // 円の内側に入り込んだ白目や下まぶたの照りは、輪の色より明るい。残すと、縁の内側に明るい弧が出て二重に見える
      const glow =
        luminance(color.data, i * 3) / Math.max(luminance(ring, 0), 0.01);
      const stray =
        smooth01((d / r - 0.6) / 0.15) * smooth01((glow - 1.02) / 0.12);
      const w =
        known.data[i] * smooth01((near.data[i] - 0.45) / 0.5) * (1 - stray);
      // 外周は、白目と混ざった描かれた色を使わず、すぐ内側の色を少し暗くして輪郭にする
      const rim =
        1 - 0.28 * smooth01((d - (r - LIMBUS_PX * 2)) / (LIMBUS_PX * 2));
      const ringRim = d > r - LIMBUS_PX ? rim : 1 + (rim - 1) * (1 - w);
      for (let c = 0; c < 3; c++) {
        filled.data[i * 3 + c] =
          (color.data[i * 3 + c] * w + ring[c] * (1 - w)) * ringRim;
      }
    }

  const iris = raster(size, size, 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const d = Math.hypot(origin.x + x - cx, origin.y + y - cy);
      for (let c = 0; c < 3; c++)
        iris.data[i * 4 + c] = clamp(filled.data[i * 3 + c], 0, 1);
      // 丸い虹彩の不透明度（シェーダーと同じ式）
      iris.data[i * 4 + 3] = smooth01(
        (r - IRIS_EDGE_PX * 0.4 + IRIS_EDGE_PX * 1.2 - d) /
          (IRIS_EDGE_PX * 1.2),
      );
    }

  if (!spot) return { iris, origin, size, highlight: null };
  const hHalf = Math.ceil(spot.radius + 5);
  const hSize = hHalf * 2 + 1;
  const hx = Math.round(spot.x) - hHalf;
  const hy = Math.round(spot.y) - hHalf;
  const light = raster(hSize, hSize, 4);
  for (let y = 0; y < hSize; y++)
    for (let x = 0; x < hSize; x++) {
      const px = hx + x;
      const py = hy + y;
      const i = pixel(px, py);
      const o = (y * hSize + x) * 4;
      // 明るさの差から不透明度を逆算し、色は点のいちばん明るい色にする
      const bx = clamp(px - origin.x, 0, size - 1);
      const by = clamp(py - origin.y, 0, size - 1);
      const behind = luminance(filled.data, (by * size + bx) * 3);
      const a =
        (luminance(flat.data, i) - behind) /
        Math.max(spot.peakLight - behind, 0.05);
      const d = Math.hypot(px - spot.x, py - spot.y);
      for (let c = 0; c < 3; c++) light.data[o + c] = spot.peak[c];
      light.data[o + 3] =
        clamp(a, 0, 1) * smooth01((spot.radius + 4.5 - d) / 3);
    }
  return {
    iris,
    origin,
    size,
    highlight: { image: light, x: hx, y: hy, size: hSize },
  };
}

function findSpot(
  flat: Raster,
  eye: EyeShape,
  threshold: number,
  seen: (x: number, y: number) => boolean,
  pixel: (x: number, y: number) => number,
) {
  const { x: cx, y: cy, radius: r } = eye.iris;
  const reach = Math.floor(r * 0.85);
  const visited = new Set<number>();
  let best: { cells: [number, number][]; sum: number } | null = null;
  const isBright = (x: number, y: number) =>
    Math.hypot(x - cx, y - cy) < reach &&
    seen(x, y) &&
    luminance(flat.data, pixel(x, y)) > threshold;
  for (let y = Math.round(cy) - reach; y <= cy + reach; y++)
    for (let x = Math.round(cx) - reach; x <= cx + reach; x++) {
      if (visited.has(pixel(x, y)) || !isBright(x, y)) continue;
      const cells: [number, number][] = [];
      const stack: [number, number][] = [[x, y]];
      visited.add(pixel(x, y));
      let sum = 0;
      while (stack.length) {
        const [px, py] = stack.pop() as [number, number];
        cells.push([px, py]);
        sum += luminance(flat.data, pixel(px, py)) - threshold;
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const nx = px + dx;
          const ny = py + dy;
          if (visited.has(pixel(nx, ny)) || !isBright(nx, ny)) continue;
          visited.add(pixel(nx, ny));
          stack.push([nx, ny]);
        }
      }
      if (!best || sum > best.sum) best = { cells, sum };
    }
  // 虹彩の面積の 2 割を超える明るい所は、ハイライトではなく虹彩そのものの明るさ
  if (!best || best.cells.length < 6) return null;
  if (best.cells.length > Math.PI * r * r * 0.2) return null;
  let sx = 0;
  let sy = 0;
  const peak = [0, 0, 0];
  let peakLight = 0;
  for (const [x, y] of best.cells) {
    sx += x;
    sy += y;
    const i = pixel(x, y);
    const l = luminance(flat.data, i);
    if (l > peakLight) {
      peakLight = l;
      for (let c = 0; c < 3; c++) peak[c] = flat.data[i + c];
    }
  }
  const x = sx / best.cells.length;
  const y = sy / best.cells.length;
  const radius = Math.max(
    ...best.cells.map(([px, py]) => Math.hypot(px - x, py - y)),
  );
  return { x, y, radius: clamp(radius + 1, 3, r * 0.5), peak, peakLight };
}

// 閉じた目の画像: 上まぶたの肌を下まぶたの縁まで延ばし、合わせ目にまつげの線を置く。
// 塗り替えるのは目の形の範囲（目頭・目尻で細くなる）だけで、色はそのすぐ外の肌からつなぐ
function closedLids(
  image: Raster,
  shapes: EyeShape[],
  grain: (x: number, y: number, strength: number) => number,
): { closed: Raster; front: Raster; skin: Raster } {
  const { width, height } = image;
  const out = raster(width, height, 3);
  out.data.set(image.data);
  const front = raster(width, height, 4);
  // 伸ばして下ろすまぶたの肌（手前の物を除いた絵）
  const skin = raster(width, height, 3);
  skin.data.set(image.data);
  for (const eye of shapes) {
    const [x0, x1] = [eye.lids.corners[0][0], eye.lids.corners[1][0]];
    const from = Math.max(0, Math.ceil(x0));
    const to = Math.min(width - 1, Math.floor(x1));
    // 目頭・目尻からの離れ具合（0 = 端、1 = 中ほど）
    const middle = (x: number) => {
      const t = clamp((x - x0) / (x1 - x0), 0, 1);
      return Math.sqrt(Math.max(0, 1 - (2 * t - 1) ** 2));
    };
    const top = (x: number) => (eye.upper[x] ?? 0) - LID_COVER_PX * middle(x);

    // 肌の色を取る所: 塗り替える範囲のすぐ外を囲む帯
    const inside = plane(width, height);
    for (let x = from; x <= to; x++) {
      const l = eye.closed[x];
      if (eye.upper[x] === null || l === null) continue;
      for (
        let y = Math.max(0, Math.floor(top(x)));
        y < Math.min(height, l + 9);
        y++
      )
        inside.data[y * width + x] = 1;
    }
    const near = blur({ ...inside, channels: 1 }, 14);
    const weight = plane(width, height);
    const band: { i: number; l: number }[] = [];
    for (let i = 0; i < near.data.length; i++)
      if (inside.data[i] === 0 && near.data[i] > 0.04)
        band.push({ i, l: luminance(image.data, i * 3) });
    // まつげ・眼鏡の縁・前髪・まゆの暗い画素を除く
    const usual = median(band.map((p) => p.l));
    // 目の下は赤みやくまで色が違うので、まぶたの色は主に目の上の肌から取る
    const below = (i: number) => {
      const l = eye.closed[clamp(i % width, from, to)];
      return l !== null && Math.floor(i / width) > l;
    };
    for (const p of band)
      if (p.l > usual * 0.85 && p.l < usual * 1.45)
        weight.data[p.i] = below(p.i) ? BELOW_WEIGHT : 1;
    const surface = blur(pullPush(image, weight), 6);
    const ahead = inFront(image, surface, eye, (x) => top(x));
    for (let i = 0; i < ahead.data.length; i++) {
      const a = ahead.data[i];
      if (a <= front.data[i * 4 + 3]) continue;
      front.data[i * 4 + 3] = a;
      for (let c = 0; c < 3; c++)
        skin.data[i * 3 + c] =
          image.data[i * 3 + c] * (1 - a) + surface.data[i * 3 + c] * a;
    }
    // 筆の跡: 目の下の肌の細かい明暗を、そのまま平行に写す（眼鏡の縁や深いしわのある所は使わない）
    let reach = 0;
    for (let x = from; x <= to; x++) {
      const l = eye.closed[x];
      if (eye.upper[x] !== null && l !== null)
        reach = Math.max(reach, l + 9 - top(x));
    }
    const offset = Math.round(reach) + 10;
    const smooth = blur(image, 7);
    const ratio = plane(width, height, 1);
    const rough = plane(width, height);
    for (let i = 0; i < ratio.data.length; i++) {
      ratio.data[i] =
        luminance(image.data, i * 3) /
        Math.max(luminance(smooth.data, i * 3), 1e-3);
      rough.data[i] = Math.abs(ratio.data[i] - 1);
    }
    const busy = blur({ ...rough, channels: 1 }, 5);
    const stroke = (x: number, y: number) => {
      const i = clamp(y + offset, 0, height - 1) * width + x;
      const use = 1 - smooth01((busy.data[i] - 0.045) / 0.04);
      return 1 + (clamp(ratio.data[i], 0.88, 1.14) - 1) * use;
    };

    // まつげの線の色: 描かれた上まぶたの縁の、暗い方の画素
    const dark: { l: number; i: number }[] = [];
    for (let x = from + 20; x < to - 20; x++) {
      const u = eye.upper[x];
      if (u === null) continue;
      for (let y = Math.round(u) - 5; y <= u + 2; y++) {
        const i = (clamp(y, 0, height - 1) * width + x) * 3;
        dark.push({ l: luminance(image.data, i), i });
      }
    }
    dark.sort((a, b) => a.l - b.l);
    const lash = [0, 0, 0];
    const take = dark.slice(0, Math.max(1, Math.floor(dark.length * 0.25)));
    for (const p of take)
      for (let c = 0; c < 3; c++) lash[c] += image.data[p.i + c] / take.length;

    for (let x = from; x <= to; x++) {
      const u = eye.upper[x];
      const l = eye.closed[x];
      if (u === null || l === null) continue;
      const m = middle(x);
      const start = top(x);
      for (
        let y = Math.max(0, Math.floor(start));
        y < Math.min(height, l + 9);
        y++
      ) {
        const i = (y * width + x) * 3;
        const v = clamp((y - start) / Math.max(l - start, 1), 0, 1);
        // 眼球の丸み: 上からの光で中ほどが明るく、合わせ目へ向かって暗い
        const across = (2 * (x - x0)) / (x1 - x0) - 1;
        const round =
          1 +
          0.1 * Math.exp(-(((v - 0.42) / 0.26) ** 2)) * (1 - across * across) -
          0.16 * v ** 3 -
          0.12 * across ** 4;
        // 上は描かれたまぶたへ、下は下まぶたの肌へ、なだらかにつなぐ
        const cover =
          smooth01((y - start) / Math.max(26 * m, 3)) *
          // 目頭・目尻の外の肌や髪へも、縦の縁を作らずにつなぐ
          smooth01((Math.min(x - x0, x1 - x) + 2) / 26) *
          smooth01((l + 8 - y) / 6);
        // まつげの線: 中ほどが太く、目頭・目尻へ細く消える
        const half = 0.8 + 1.9 * m;
        const line =
          smooth01((half + 1.6 - Math.abs(y - (l - 1.5))) / 3) *
          (0.45 + 0.4 * m);
        const g = grain(x, y, 0.8) * stroke(x, y);
        for (let c = 0; c < 3; c++) {
          const s = clamp(surface.data[i + c] * round * g, 0, 1);
          const painted = image.data[i + c] * (1 - cover) + s * cover;
          out.data[i + c] = painted * (1 - line) + lash[c] * line;
        }
      }
    }
  }
  // 縮小版を読むときに縁がにじまないよう、色は不透明でない所にも入れておく
  for (let i = 0; i < width * height; i++)
    for (let c = 0; c < 3; c++) front.data[i * 4 + c] = image.data[i * 3 + c];
  return { closed: out, front, skin };
}

// まぶたの手前にある物（前髪、眼鏡の枠）の不透明度。
// まぶたの肌と明るさが違い、塗り替える範囲の上や横の外まで続いているものだけを拾う（二重の線は、範囲の中で終わる）
function inFront(
  image: Raster,
  surface: Raster,
  eye: EyeShape,
  top: (x: number) => number,
): Plane {
  const { width, height } = image;
  const out = plane(width, height);
  const [a, b] = eye.lids.corners;
  const from = Math.max(0, Math.round(a[0]) - FRONT_REACH_PX);
  const to = Math.min(width - 1, Math.round(b[0]) + FRONT_REACH_PX);
  const highest = Math.min(a[1], b[1]);
  const fine = blur(image, 0.7);
  const unlike = plane(width, height);
  const stack: number[] = [];
  const reached = new Uint8Array(width * height);
  for (let x = from; x <= to; x++) {
    const line = eye.upper[x] ?? (x < (a[0] + b[0]) / 2 ? a[1] : b[1]);
    const start = Math.max(
      0,
      Math.round(top(clamp(x, Math.ceil(a[0]), Math.floor(b[0])))) -
        FRONT_REACH_PX,
    );
    for (let y = start; y < line - FRONT_GAP_PX; y++) {
      const i = y * width + x;
      const ratio =
        luminance(fine.data, i * 3) /
        Math.max(luminance(surface.data, i * 3), 0.02);
      unlike.data[i] =
        Math.max(
          smooth01((0.9 - ratio) / 0.22),
          smooth01((ratio - 1.2) / 0.3),
        ) * smooth01((line - FRONT_GAP_PX - y) / 6);
      // 上の外か、目尻・目頭より高い所の横の外から続く物
      const outside =
        y <= start + 2 || ((x === from || x === to) && y < highest - 24);
      if (outside && unlike.data[i] > 0.3) {
        reached[i] = 1;
        stack.push(i);
      }
    }
  }
  while (stack.length) {
    const i = stack.pop() as number;
    out.data[i] = unlike.data[i];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const j = i + dy * width + dx;
        if (j < 0 || j >= reached.length || reached[j]) continue;
        if (unlike.data[j] <= 0.12) continue;
        reached[j] = 1;
        stack.push(j);
      }
  }
  return out;
}

function packAtlas(parts: { image: Raster; at: number[] }[]): Raster {
  const width =
    Math.max(...parts.map((p) => p.at[0] + p.image.width)) + ATLAS_PAD_PX;
  const height =
    Math.max(...parts.map((p) => p.at[1] + p.image.height)) + ATLAS_PAD_PX;
  const atlas = raster(width, height, 4);
  for (const { image, at } of parts)
    for (let y = -ATLAS_PAD_PX; y < image.height + ATLAS_PAD_PX; y++)
      for (let x = -ATLAS_PAD_PX; x < image.width + ATLAS_PAD_PX; x++) {
        // 隣の層や空白がにじまないよう、縁の色を余白まで延ばす
        const s =
          (clamp(y, 0, image.height - 1) * image.width +
            clamp(x, 0, image.width - 1)) *
          4;
        const o = ((at[1] + y) * width + at[0] + x) * 4;
        for (let c = 0; c < 4; c++) atlas.data[o + c] = image.data[s + c];
      }
  return atlas;
}
