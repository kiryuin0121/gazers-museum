import {
  DataTexture,
  FloatType,
  NearestFilter,
  RGBAFormat,
} from "three/webgpu";
import { columnProfile } from "@/lib/eyeLidCurves";
import type { Painting } from "@/lib/paintings";

export { eyeXRange, maxLidDrop } from "@/lib/eyeLidCurves";

// まぶたの線（3 次ベジェ）を、目元の画像の列ごとの y にした表。
// シェーダーは x からベジェの y を解けないので、前もって列ごとに計算して 1 行のテクスチャにする。
// tools/paintings/eye_layers.py の column_profile と同じ計算
//   R: 開いた上まぶた  G: 下まぶた  B: 閉じたときの上まぶた
// 目の外の列は、上まぶたを下・下まぶたを上に置いて「見える範囲なし・まぶたを動かさない」にする
export const OUTSIDE_TOP = 9999;
export const OUTSIDE_BOTTOM = -9999;

export function createLidProfileTexture(painting: Painting) {
  const width = painting.eyeRegion.width;
  const data = new Float32Array(width * 4);
  for (let x = 0; x < width; x++) {
    data[x * 4] = OUTSIDE_TOP;
    data[x * 4 + 1] = OUTSIDE_BOTTOM;
    data[x * 4 + 2] = OUTSIDE_TOP;
    data[x * 4 + 3] = 0;
  }
  for (const eye of painting.eyes) {
    if (!eye.lids) continue;
    const upper = columnProfile(eye.lids, "upper", width);
    const lower = columnProfile(eye.lids, "lower", width);
    const closed = columnProfile(eye.lids, "closed", width);
    for (let x = 0; x < width; x++) {
      const u = upper[x];
      const l = lower[x];
      const c = closed[x];
      if (u === null || l === null || c === null) continue;
      data[x * 4] = u;
      data[x * 4 + 1] = l;
      data[x * 4 + 2] = c;
      data[x * 4 + 3] = 1;
    }
  }
  const texture = new DataTexture(data, width, 1, RGBAFormat, FloatType);
  // 補間すると、目の外の値（9999）と混ざる。1 列ずつそのまま読む
  texture.magFilter = NearestFilter;
  texture.minFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}
