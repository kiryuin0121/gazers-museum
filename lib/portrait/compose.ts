import {
  luminancePlane,
  type Plane,
  plane,
  pullPush,
  type Raster,
  raster,
  sampleCubicInto,
  sampleInto,
  samplePlane,
  shrink,
} from "./raster";

// 描き替えた頭部を、合格済みの原画に戻す。
// 画像の編集は、頼んでいない所も少しずつ描き直し、わずかにずらすことがある。
// 衣装・手・背景は原画の画素のまま保ち、描き替えた絵からは頭部だけを、位置と色をそろえて入れる

// 絵の中の、切り出した正方形の範囲（絵の px）
export type CropRect = { x: number; y: number; size: number };

export type Fit = {
  // 切り出しの中心を軸にした、ずれ（一辺を 1 とした割合）・拡大・回転（ラジアン）
  dx: number;
  dy: number;
  scale: number;
  angle: number;
  // 位置を合わせた後に残った、頭部の外の明るさの差（0〜1 の値の二乗平均の平方根）
  residual: number;
};

const LEVELS = [96, 192, 384];

// 頭部の外（替えない所）が原画と重なるように、描き替えた絵のずれを測る
export function alignHead(
  base: Raster,
  head: Raster,
  mask: Plane,
  rect: CropRect,
): Fit {
  const p = { dx: 0, dy: 0, scale: 1, angle: 0, gain: 1, bias: 0 };
  let residual = 0;
  for (const n of LEVELS) {
    // 縮めた原画の切り出しと、縮めた描き替えの絵
    const reference = raster(n, n, 3);
    const crop = raster(Math.round(rect.size), Math.round(rect.size), 3);
    for (let y = 0; y < crop.height; y++)
      for (let x = 0; x < crop.width; x++)
        sampleInto(
          base,
          rect.x + ((x + 0.5) * rect.size) / crop.width - 0.5,
          rect.y + ((y + 0.5) * rect.size) / crop.height - 0.5,
          crop.data,
          (y * crop.width + x) * 3,
        );
    reference.data.set(shrink(crop, n, n).data);
    const target = luminancePlane(reference);
    const source = luminancePlane(shrink(head, n, n));
    const weight = plane(n, n);
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const m = samplePlane(
          mask,
          rect.x + ((x + 0.5) * rect.size) / n - 0.5,
          rect.y + ((y + 0.5) * rect.size) / n - 0.5,
        );
        // 端の 2% は、縁の描かれ方が変わりやすいので使わない
        const edge = Math.min(x, y, n - 1 - x, n - 1 - y) / n;
        weight.data[y * n + x] = m < 0.02 && edge > 0.02 ? 1 : 0;
      }
    for (let iteration = 0; iteration < 25; iteration++) {
      const size = 6;
      const a = new Float64Array(size * size);
      const b = new Float64Array(size);
      let error = 0;
      let count = 0;
      const cos = Math.cos(p.angle) * p.scale;
      const sin = Math.sin(p.angle) * p.scale;
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const i = y * n + x;
          if (weight.data[i] === 0) continue;
          const u = (x + 0.5) / n - 0.5;
          const v = (y + 0.5) / n - 0.5;
          const sx = (cos * u - sin * v + p.dx + 0.5) * n - 0.5;
          const sy = (sin * u + cos * v + p.dy + 0.5) * n - 0.5;
          const value = samplePlane(source, sx, sy);
          const gx =
            (samplePlane(source, sx + 0.5, sy) -
              samplePlane(source, sx - 0.5, sy)) *
            n *
            p.gain;
          const gy =
            (samplePlane(source, sx, sy + 0.5) -
              samplePlane(source, sx, sy - 0.5)) *
            n *
            p.gain;
          const r = target.data[i] - (value * p.gain + p.bias);
          // 描き直された細部に引っ張られないよう、大きく違う画素を弱める
          const w = 1 / (1 + (r / 0.03) ** 2);
          const ru = -Math.sin(p.angle) * u - Math.cos(p.angle) * v;
          const rv = Math.cos(p.angle) * u - Math.sin(p.angle) * v;
          const j = [
            gx,
            gy,
            gx * (Math.cos(p.angle) * u - Math.sin(p.angle) * v) +
              gy * (Math.sin(p.angle) * u + Math.cos(p.angle) * v),
            (gx * ru + gy * rv) * p.scale,
            value,
            1,
          ];
          for (let s = 0; s < size; s++) {
            b[s] += w * j[s] * r;
            for (let t = 0; t < size; t++) a[s * size + t] += w * j[s] * j[t];
          }
          error += r * r;
          count += 1;
        }
      residual = Math.sqrt(error / Math.max(count, 1));
      const step = solve(a, b, size);
      if (!step) break;
      p.dx += step[0];
      p.dy += step[1];
      p.scale += step[2];
      p.angle += step[3];
      p.gain += step[4];
      p.bias += step[5];
      if (Math.max(...step.slice(0, 4).map(Math.abs)) < 0.02 / n) break;
    }
  }
  return { dx: p.dx, dy: p.dy, scale: p.scale, angle: p.angle, residual };
}

function solve(a: Float64Array, b: Float64Array, n: number): number[] | null {
  const m = Array.from({ length: n }, (_, i) => [
    ...a.slice(i * n, i * n + n),
    b[i],
  ]);
  for (let i = 0; i < n; i++) m[i][i] *= 1 + 1e-6;
  for (let c = 0; c < n; c++) {
    let best = c;
    for (let r = c + 1; r < n; r++)
      if (Math.abs(m[r][c]) > Math.abs(m[best][c])) best = r;
    if (Math.abs(m[best][c]) < 1e-12) return null;
    [m[c], m[best]] = [m[best], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

export type Composed = {
  image: Raster;
  fit: Fit;
  // 描き替えの絵の上の点（px）を、絵の座標（px）へ移す
  toPainting: (points: Float32Array) => Float32Array;
  // 絵の座標（px）で、位置と色をそろえた描き替えの絵を読む。目元を高い解像度で切り出すのに使う
  readHead: (
    x: number,
    y: number,
    out: Float32Array | number[],
    at?: number,
  ) => void;
};

export function composeHead(
  base: Raster,
  head: Raster,
  mask: Plane,
  rect: CropRect,
): Composed {
  const fit = alignHead(base, head, mask, rect);
  const cos = Math.cos(fit.angle) * fit.scale;
  const sin = Math.sin(fit.angle) * fit.scale;
  const toHead = (x: number, y: number): [number, number] => {
    const u = (x + 0.5 - rect.x) / rect.size - 0.5;
    const v = (y + 0.5 - rect.y) / rect.size - 0.5;
    return [
      (cos * u - sin * v + fit.dx + 0.5) * head.width - 0.5,
      (sin * u + cos * v + fit.dy + 0.5) * head.height - 0.5,
    ];
  };

  // 色のそろえ: 頭部の外で「原画 − 描き替え」のゆるい差を測り、内側へなめらかに広げて足す。
  // 描き替えで全体がわずかに明るく・黄色くなっても、境目に段が出ない
  const n = 192;
  const difference = raster(n, n, 3);
  const weight = plane(n, n);
  const small = shrink(head, n * 2, n * 2);
  const a = [0, 0, 0];
  const b = [0, 0, 0];
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const px = rect.x + ((x + 0.5) * rect.size) / n - 0.5;
      const py = rect.y + ((y + 0.5) * rect.size) / n - 0.5;
      const [hx, hy] = toHead(px, py);
      sampleInto(base, px, py, a);
      sampleInto(
        small,
        ((hx + 0.5) * small.width) / head.width - 0.5,
        ((hy + 0.5) * small.height) / head.height - 0.5,
        b,
      );
      const i = y * n + x;
      let spread = 0;
      for (let c = 0; c < 3; c++) {
        difference.data[i * 3 + c] = a[c] - b[c];
        spread = Math.max(spread, Math.abs(a[c] - b[c]));
      }
      // 描き直された輪郭など、大きく違う所は色の差として扱わない
      weight.data[i] =
        samplePlane(mask, px, py) < 0.05 && spread < 0.12 ? 1 : 0;
    }
  const tint = pullPush(difference, weight);

  const shift = [0, 0, 0];
  const readHead: Composed["readHead"] = (x, y, out, at = 0) => {
    const [hx, hy] = toHead(x, y);
    sampleCubicInto(head, hx, hy, out, at);
    sampleInto(
      tint,
      ((x + 0.5 - rect.x) / rect.size) * n - 0.5,
      ((y + 0.5 - rect.y) / rect.size) * n - 0.5,
      shift,
    );
    for (let c = 0; c < 3; c++)
      out[at + c] = Math.min(1, Math.max(0, out[at + c] + shift[c]));
  };

  // 絵の解像度は描き替えの絵より低いので、画素の広さで平均して読む（1 点だけ読むと、髪の線がぎざつく）
  const image = raster(base.width, base.height, 3);
  image.data.set(base.data);
  const taps = Math.max(1, Math.ceil(head.width / rect.size));
  const sample = [0, 0, 0];
  const y1 = Math.min(base.height, Math.ceil(rect.y + rect.size));
  const x1 = Math.min(base.width, Math.ceil(rect.x + rect.size));
  for (let y = Math.max(0, Math.floor(rect.y)); y < y1; y++)
    for (let x = Math.max(0, Math.floor(rect.x)); x < x1; x++) {
      const m = mask.data[y * mask.width + x];
      if (m <= 0.002) continue;
      const sum = [0, 0, 0];
      for (let j = 0; j < taps; j++)
        for (let i = 0; i < taps; i++) {
          readHead(
            x + (i + 0.5) / taps - 0.5,
            y + (j + 0.5) / taps - 0.5,
            sample,
          );
          for (let c = 0; c < 3; c++) sum[c] += sample[c];
        }
      const o = (y * base.width + x) * 3;
      for (let c = 0; c < 3; c++)
        image.data[o + c] =
          image.data[o + c] * (1 - m) + (sum[c] / (taps * taps)) * m;
    }
  const toPainting: Composed["toPainting"] = (points) => {
    const out = new Float32Array(points.length);
    const s2 = fit.scale * fit.scale;
    for (let i = 0; i < points.length; i += 2) {
      const a = (points[i] + 0.5) / head.width - 0.5 - fit.dx;
      const b = (points[i + 1] + 0.5) / head.height - 0.5 - fit.dy;
      out[i] = ((cos * a + sin * b) / s2 + 0.5) * rect.size + rect.x - 0.5;
      out[i + 1] = ((cos * b - sin * a) / s2 + 0.5) * rect.size + rect.y - 0.5;
    }
    return out;
  };
  return { image, fit, readHead, toPainting };
}
