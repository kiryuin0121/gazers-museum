import type { Painting } from "@/lib/paintings";
import { brushed } from "./brush";
import { composeHead } from "./compose";
import { costumeFiles, type PublicCostume } from "./costume";
import {
  buildEyeLayers,
  type EyeShape,
  eyeCrop,
  eyeShape,
  readCrop,
} from "./eyeLayers";
import { EYE_SIDES, type FacePoints } from "./faceMesh";
import { checkQuality, type QualityReport } from "./quality";
import { type Plane, type Raster, sampleInto, samplePlane } from "./raster";

// 描き替えた頭部から、展示室に掛けられる絵（画像と目の層と設定）を組み立てる。
// ブラウザの Worker（studioWorker.ts）と、手元の確認（tools/portraits/layers.ts）で同じ処理を使う

export type BuildInput = {
  id: string;
  costume: PublicCostume;
  // 原画と、頭部のマスク（同じ大きさ）
  base: Raster;
  mask: Plane;
  // ひびの暗い線の濃さ（原画と同じ大きさ。原画にはもう入っている）
  cracks: Plane;
  // 描き替えた頭部の切り出しと、その中の顔の点（切り出しの px）
  head: Raster;
  headPoints: FacePoints;
  // 写真の顔の点（写真の px）
  photoPoints: FacePoints;
};

export type BuiltPortrait = {
  // 画像の欄には、下の images の名前が入っている（保存するときに画像と結び付ける）
  painting: Painting;
  images: Record<string, Raster>;
  shapes: EyeShape[];
  quality: QualityReport;
};

export function buildPortrait(input: BuildInput): BuiltPortrait {
  const { costume, base, mask, head } = input;
  const k = base.width / costume.size.width;
  const rect = {
    x: costume.headCrop.x * k,
    y: costume.headCrop.y * k,
    size: costume.headCrop.size * k,
  };
  const composed = composeHead(base, brushed(head), mask, rect);
  // 頭部にも、原画と続く同じひびを入れる
  const pixels = composed.image.data;
  for (let i = 0; i < mask.data.length; i++) {
    const shade = 1 - CRACK_DARKNESS * input.cracks.data[i] * mask.data[i];
    for (let c = 0; c < 3; c++) pixels[i * 3 + c] *= shade;
  }
  const points = composed.toPainting(input.headPoints);
  const crop = eyeCrop(points, base);
  const behind = [0, 0, 0];
  // 目元は、縮める前の頭部の絵から直に切り出す（合成した絵から拡大するより細かい）
  const region = readCrop(crop, (x, y, out, at) => {
    composed.readHead(x, y, out, at);
    const m = samplePlane(mask, x, y);
    if (m >= 0.998) return;
    sampleInto(base, x, y, behind);
    for (let c = 0; c < 3; c++)
      out[at + c] = out[at + c] * m + behind[c] * (1 - m);
  });
  const shapes = EYE_SIDES.map((side) => eyeShape(region, points, crop, side));
  const layers = buildEyeLayers(region, shapes);
  const { atlas, ...files } = layers.images;
  const painting: Painting = {
    id: input.id,
    title: costume.title,
    artist: "",
    source: { url: "", license: "" },
    physicalSizeCm: costume.physicalSizeCm,
    pxPerCm: base.width / costume.physicalSizeCm.width,
    // 描かれた時点でこちらを見ている顔なので、動かす量は控えめにする
    gazeK: GAZE_K,
    eyeballRadiusPx: layers.eyeballRadiusPx,
    lidFollow: LID_FOLLOW,
    gazeRangeY: GAZE_RANGE_Y,
    eyes: layers.eyes,
    base: { file: "base", width: base.width, height: base.height },
    eyeRegion: {
      file: "low",
      width: crop.width,
      height: crop.height,
      rect: crop.rect,
    },
    eyeLayers: {
      ...(Object.fromEntries(Object.keys(files).map((n) => [n, n])) as Record<
        keyof typeof files,
        string
      >),
      atlas: { file: "atlas", width: atlas.width, height: atlas.height },
      ...layers.settings,
    },
    craquelureNormal: costumeFiles(costume.id).craquelure,
  };
  return {
    painting,
    images: { base: composed.image, ...layers.images },
    shapes,
    quality: checkQuality(composed.fit, input.photoPoints, points, shapes),
  };
}

const GAZE_K = 0.5;
// 下を見るとき、上まぶたが虹彩に付いて下がる割合
const LID_FOLLOW = 0.7;
// 虹彩が上下に動く範囲 px（目の幅 208px に対して）。広いと、虹彩が下まぶたで四角く切れる
const GAZE_RANGE_Y = 16;
// ひびの線で、色を暗くする割合の上限
export const CRACK_DARKNESS = 0.42;
