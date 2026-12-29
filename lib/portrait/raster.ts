// 画素の計算の土台。値は sRGB のまま 0〜1（目元のシェーダーが sRGB の値で合成するのに合わせる）。
// ブラウザの Worker と、手元の確認用のスクリプトの両方で動かすので、DOM には触らない

export type Raster = {
  width: number;
  height: number;
  channels: number;
  data: Float32Array;
};

export type Plane = { width: number; height: number; data: Float32Array };

export function raster(
  width: number,
  height: number,
  channels: number,
  fill = 0,
): Raster {
  const data = new Float32Array(width * height * channels);
  if (fill !== 0) data.fill(fill);
  return { width, height, channels, data };
}

export function plane(width: number, height: number, fill = 0): Plane {
  const data = new Float32Array(width * height);
  if (fill !== 0) data.fill(fill);
  return { width, height, data };
}

export const clamp = (x: number, lo: number, hi: number) =>
  x < lo ? lo : x > hi ? hi : x;

export function smooth01(x: number) {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

// RGBA の 8bit（ImageData など）から RGB の値へ
export function fromRgba8(
  bytes: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): Raster {
  const out = raster(width, height, 3);
  for (let i = 0, j = 0; i < width * height * 4; i += 4, j += 3) {
    out.data[j] = bytes[i] / 255;
    out.data[j + 1] = bytes[i + 1] / 255;
    out.data[j + 2] = bytes[i + 2] / 255;
  }
  return out;
}

export function toRgba8(image: Raster): Uint8ClampedArray<ArrayBuffer> {
  const { width, height, channels, data } = image;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < out.length; i += 4, j += channels) {
    out[i] = data[j] * 255;
    out[i + 1] = data[j + 1] * 255;
    out[i + 2] = data[j + 2] * 255;
    out[i + 3] = channels === 4 ? data[j + 3] * 255 : 255;
  }
  return out;
}

export function luminancePlane(image: Raster): Plane {
  const out = plane(image.width, image.height);
  for (let i = 0, j = 0; i < out.data.length; i++, j += image.channels)
    out.data[i] =
      0.299 * image.data[j] +
      0.587 * image.data[j + 1] +
      0.114 * image.data[j + 2];
  return out;
}

// 双一次の補間で 1 画素を読む（画素の中心を整数の座標とする。外は端の値）
export function sampleInto(
  image: Raster,
  x: number,
  y: number,
  out: Float32Array | number[],
  at = 0,
) {
  const { width, height, channels, data } = image;
  const cx = clamp(x, 0, width - 1);
  const cy = clamp(y, 0, height - 1);
  const x0 = Math.min(Math.floor(cx), width - 2);
  const y0 = Math.min(Math.floor(cy), height - 2);
  const fx = cx - x0;
  const fy = cy - y0;
  const a = (y0 * width + x0) * channels;
  const b = a + width * channels;
  for (let c = 0; c < channels; c++) {
    const top = data[a + c] * (1 - fx) + data[a + channels + c] * fx;
    const bottom = data[b + c] * (1 - fx) + data[b + channels + c] * fx;
    out[at + c] = top * (1 - fy) + bottom * fy;
  }
}

export function samplePlane(p: Plane, x: number, y: number): number {
  const cx = clamp(x, 0, p.width - 1);
  const cy = clamp(y, 0, p.height - 1);
  const x0 = Math.min(Math.floor(cx), p.width - 2);
  const y0 = Math.min(Math.floor(cy), p.height - 2);
  const fx = cx - x0;
  const fy = cy - y0;
  const i = y0 * p.width + x0;
  const d = p.data;
  return (
    (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) +
    (d[i + p.width] * (1 - fx) + d[i + p.width + 1] * fx) * fy
  );
}

// 双三次（Catmull-Rom）で読む。目元を拡大するときに、双一次より線がぼけない
export function sampleCubicInto(
  image: Raster,
  x: number,
  y: number,
  out: Float32Array | number[],
  at = 0,
) {
  const { width, height, channels, data } = image;
  const x1 = Math.floor(x);
  const y1 = Math.floor(y);
  const weights = (t: number) => [
    ((-t + 2) * t - 1) * t * 0.5,
    ((3 * t - 5) * t * t + 2) * 0.5,
    ((-3 * t + 4) * t + 1) * t * 0.5,
    (t - 1) * t * t * 0.5,
  ];
  const wx = weights(x - x1);
  const wy = weights(y - y1);
  for (let c = 0; c < channels; c++) {
    let sum = 0;
    for (let j = 0; j < 4; j++) {
      const row = clamp(y1 - 1 + j, 0, height - 1) * width;
      let line = 0;
      for (let i = 0; i < 4; i++)
        line +=
          wx[i] * data[(row + clamp(x1 - 1 + i, 0, width - 1)) * channels + c];
      sum += wy[j] * line;
    }
    out[at + c] = clamp(sum, 0, 1);
  }
}

// 面積で平均して縮める（scale は 1 より小さい値）
export function shrink(image: Raster, width: number, height: number): Raster {
  const out = raster(width, height, image.channels);
  const { channels } = image;
  const sx = image.width / width;
  const sy = image.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = y * sy;
    const y1 = Math.min((y + 1) * sy, image.height);
    for (let x = 0; x < width; x++) {
      const x0 = x * sx;
      const x1 = Math.min((x + 1) * sx, image.width);
      const o = (y * width + x) * channels;
      let total = 0;
      for (let yy = Math.floor(y0); yy < y1; yy++) {
        const wy = Math.min(yy + 1, y1) - Math.max(yy, y0);
        for (let xx = Math.floor(x0); xx < x1; xx++) {
          const w = wy * (Math.min(xx + 1, x1) - Math.max(xx, x0));
          const i = (yy * image.width + xx) * channels;
          for (let c = 0; c < channels; c++)
            out.data[o + c] += image.data[i + c] * w;
          total += w;
        }
      }
      for (let c = 0; c < channels; c++) out.data[o + c] /= total;
    }
  }
  return out;
}

// ガウスぼかし（端は端の値を延ばす）。channels ごとに独立
export function blur(image: Raster, sigma: number): Raster {
  if (sigma <= 0) return { ...image, data: image.data.slice() };
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    kernel[i + radius] = Math.exp((-i * i) / (2 * sigma * sigma));
    sum += kernel[i + radius];
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  const { width, height, channels, data } = image;
  const temp = new Float32Array(data.length);
  const out = new Float32Array(data.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      for (let k = -radius; k <= radius; k++) {
        const i = (y * width + clamp(x + k, 0, width - 1)) * channels;
        const o = (y * width + x) * channels;
        const w = kernel[k + radius];
        for (let c = 0; c < channels; c++) temp[o + c] += data[i + c] * w;
      }
  for (let y = 0; y < height; y++)
    for (let k = -radius; k <= radius; k++) {
      const row = clamp(y + k, 0, height - 1) * width * channels;
      const o = y * width * channels;
      const w = kernel[k + radius];
      for (let i = 0; i < width * channels; i++)
        out[o + i] += temp[row + i] * w;
    }
  return { width, height, channels, data: out };
}

// 重みの付いた画素だけから、残りをなめらかに埋める（縮めながら平均し、広げながら埋める）
export function pullPush(image: Raster, weight: Plane): Raster {
  type Level = {
    width: number;
    height: number;
    w: Float32Array;
    v: Float32Array;
  };
  const { channels } = image;
  const levels: Level[] = [];
  const first: Level = {
    width: image.width,
    height: image.height,
    w: weight.data.slice(),
    v: new Float32Array(image.data.length),
  };
  for (let i = 0; i < first.w.length; i++)
    for (let c = 0; c < channels; c++)
      first.v[i * channels + c] = image.data[i * channels + c] * first.w[i];
  levels.push(first);
  while (
    levels[levels.length - 1].width > 1 ||
    levels[levels.length - 1].height > 1
  ) {
    const from = levels[levels.length - 1];
    const width = Math.ceil(from.width / 2);
    const height = Math.ceil(from.height / 2);
    const to: Level = {
      width,
      height,
      w: new Float32Array(width * height),
      v: new Float32Array(width * height * channels),
    };
    // 2 項の核 [1 3 3 1] で縮める（2x2 の平均だけだと、埋めた面に四角い段が出る）
    const k = [1, 3, 3, 1];
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const o = y * width + x;
        for (let j = 0; j < 4; j++) {
          const yy = y * 2 - 1 + j;
          if (yy < 0 || yy >= from.height) continue;
          for (let i = 0; i < 4; i++) {
            const xx = x * 2 - 1 + i;
            if (xx < 0 || xx >= from.width) continue;
            const s = yy * from.width + xx;
            // 重みは合計（平均の 4 倍）で伝え、1 で頭打ちにする。平均で伝えると、縁のすぐ内側から
            // 全体の平均の色に寄ってしまい、埋めた所の縁に段が見える
            const kw = (k[i] * k[j]) / 16;
            to.w[o] += from.w[s] * kw;
            for (let c = 0; c < channels; c++)
              to.v[o * channels + c] += from.v[s * channels + c] * kw;
          }
        }
        // 重みは 1 で頭打ち（広い面の値が、狭い面の値を押しのけない）
        if (to.w[o] > 1) {
          for (let c = 0; c < channels; c++) to.v[o * channels + c] /= to.w[o];
          to.w[o] = 1;
        }
      }
    levels.push(to);
  }
  // いちばん粗い段から、足りない分（1 − 重み）を粗い段の値で埋めて戻す
  let filled: Raster | null = null;
  for (let l = levels.length - 1; l >= 0; l--) {
    const level = levels[l];
    const out = raster(level.width, level.height, channels);
    const sample = new Float32Array(channels);
    for (let y = 0; y < level.height; y++)
      for (let x = 0; x < level.width; x++) {
        const i = y * level.width + x;
        const w = Math.min(level.w[i], 1);
        if (filled && w < 1) {
          if (filled.width > 1 && filled.height > 1)
            sampleInto(filled, x / 2 - 0.25, y / 2 - 0.25, sample);
          else for (let c = 0; c < channels; c++) sample[c] = filled.data[c];
        }
        for (let c = 0; c < channels; c++) {
          const own = level.v[i * channels + c];
          out.data[i * channels + c] = filled
            ? own + sample[c] * (1 - w)
            : own / Math.max(level.w[i], 1e-6);
        }
      }
    filled = out;
  }
  return filled as Raster;
}
