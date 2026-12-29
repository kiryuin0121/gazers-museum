import { type Raster, raster } from "./raster";

// 毛穴・肌の粒・1 本ずつのひげなど、写真の細かさだけを、短い筆の面にまとめる（異方性の桑原フィルター）。
// 画像の生成は、同じ指示でも肌に写真の粒を残すことがある。ここで毎回同じだけ消して、手袋や襟の塗りにそろえる。
// 平らな所は近くの色の平均、縁はどちらか片側の平均になるので、目・口・ほくろ・しわの輪郭は残る

const SECTORS = 8;
// 筆の面の半径（切り出しの一辺 1536px のときの px）。毛穴（約 3px）より大きく、まつげの束（約 8px）より小さく
const RADIUS = 4;
// 元の絵を残す割合。筆の境の、わずかな乱れを残す
const KEEP = 0.15;
const ANGLES = 24;
const STRETCHES = 5;

// 面の向き（明るさの勾配から）と、向きのはっきりしている度合い。筆は形の流れに沿わせる
function flow(image: Raster) {
  const { width, height, data } = image;
  const n = width * height;
  const e = new Float32Array(n);
  const f = new Float32Array(n);
  const g = new Float32Array(n);
  const light = new Float32Array(n);
  for (let i = 0; i < n; i++)
    light[i] =
      0.299 * data[i * 3] + 0.587 * data[i * 3 + 1] + 0.114 * data[i * 3 + 2];
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const gx = (light[i + 1] - light[i - 1]) / 2;
      const gy = (light[i + width] - light[i - width]) / 2;
      e[i] = gx * gx;
      f[i] = gx * gy;
      g[i] = gy * gy;
    }
  // 箱の平均を 2 回（向きは広く見て決める）
  const smooth = (p: Float32Array) => {
    const r = 5;
    const temp = new Float32Array(n);
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 0; y < height; y++) {
        let sum = 0;
        for (let x = -r; x < width; x++) {
          if (x + r < width) sum += p[y * width + x + r];
          if (x - r - 1 >= 0) sum -= p[y * width + x - r - 1];
          if (x >= 0) temp[y * width + x] = sum;
        }
      }
      for (let x = 0; x < width; x++) {
        let sum = 0;
        for (let y = -r; y < height; y++) {
          if (y + r < height) sum += temp[(y + r) * width + x];
          if (y - r - 1 >= 0) sum -= temp[(y - r - 1) * width + x];
          if (y >= 0) p[y * width + x] = sum / (2 * r + 1) ** 2;
        }
      }
    }
  };
  smooth(e);
  smooth(f);
  smooth(g);
  return { e, f, g };
}

export function brushed(image: Raster, amount = 1): Raster {
  const { width, height, data } = image;
  const out = raster(width, height, 3);
  out.data.set(data);
  const { e, f, g } = flow(image);
  const radius = Math.max(2, (RADIUS * width) / 1536);
  // 円の中の点を、8 つの向きの扇に分けて前もって並べる
  const cells: { u: number; v: number; w: number; s: number }[] = [];
  const reach = Math.ceil(radius);
  for (let v = -reach; v <= reach; v++)
    for (let u = -reach; u <= reach; u++) {
      const d = Math.hypot(u, v) / radius;
      if (d > 1 || (u === 0 && v === 0)) continue;
      const s =
        Math.floor((Math.atan2(v, u) / (Math.PI * 2) + 1) * SECTORS + 0.5) %
        SECTORS;
      cells.push({ u, v, w: Math.exp(-2 * d * d), s });
    }
  const count = cells.length;
  // 筆の向き（ANGLES 通り）と細長さ（STRETCHES 段）ごとの、読む画素の位置の表
  const table = new Int16Array(ANGLES * STRETCHES * count * 2);
  for (let a = 0; a < ANGLES; a++)
    for (let t = 0; t < STRETCHES; t++) {
      const angle = (a / ANGLES) * Math.PI;
      const long = 1 + (t / (STRETCHES - 1)) * 0.9;
      cells.forEach(({ u, v }, n) => {
        const pu = u * long;
        const pv = v / long;
        const at = ((a * STRETCHES + t) * count + n) * 2;
        table[at] = Math.round(Math.cos(angle) * pu - Math.sin(angle) * pv);
        table[at + 1] = Math.round(Math.sin(angle) * pu + Math.cos(angle) * pv);
      });
    }
  const W = Float32Array.from(cells, (c) => c.w);
  const S = Uint8Array.from(cells, (c) => c.s);
  const mean = new Float64Array(SECTORS * 4);
  const square = new Float64Array(SECTORS);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const spread = Math.sqrt((e[i] - g[i]) ** 2 + 4 * f[i] * f[i]);
      const strength = spread / (e[i] + g[i] + 1e-7);
      // 勾配に直角な向き = 形の流れ
      const angle = 0.5 * Math.atan2(2 * f[i], e[i] - g[i]) + Math.PI / 2;
      const turn = Math.round((angle / Math.PI) * ANGLES + ANGLES) % ANGLES;
      const stretch = Math.round(strength * (STRETCHES - 1));
      let at = (turn * STRETCHES + stretch) * count * 2;
      mean.fill(0);
      square.fill(0);
      const i3 = i * 3;
      const l0 = data[i3] + data[i3 + 1] + data[i3 + 2];
      // 真ん中の画素は、どの扇にも入れる
      for (let k = 0; k < SECTORS; k++) {
        mean[k * 4] = data[i3];
        mean[k * 4 + 1] = data[i3 + 1];
        mean[k * 4 + 2] = data[i3 + 2];
        mean[k * 4 + 3] = 1;
        square[k] = l0 * l0;
      }
      for (let n = 0; n < count; n++) {
        let px = x + table[at++];
        let py = y + table[at++];
        if (px < 0) px = 0;
        else if (px >= width) px = width - 1;
        if (py < 0) py = 0;
        else if (py >= height) py = height - 1;
        const j = (py * width + px) * 3;
        const w = W[n];
        const k = S[n];
        const r = data[j];
        const gg = data[j + 1];
        const b = data[j + 2];
        const l = r + gg + b;
        mean[k * 4] += r * w;
        mean[k * 4 + 1] += gg * w;
        mean[k * 4 + 2] += b * w;
        mean[k * 4 + 3] += w;
        square[k] += l * l * w;
      }
      let total = 0;
      let r = 0;
      let gg = 0;
      let b = 0;
      for (let k = 0; k < SECTORS; k++) {
        const w = mean[k * 4 + 3];
        const mr = mean[k * 4] / w;
        const mg = mean[k * 4 + 1] / w;
        const mb = mean[k * 4 + 2] / w;
        const ml = mr + mg + mb;
        const variance = Math.max(0, square[k] / w - ml * ml);
        // ばらつきの小さい扇ほど強く選ぶ。平らな所では、どの扇もほぼ同じ重みになる
        const q = 1 / (1 + (variance / 0.0009) ** 2);
        const weight = q * q + 1e-6;
        total += weight;
        r += mr * weight;
        gg += mg * weight;
        b += mb * weight;
      }
      const a = amount * (1 - KEEP);
      out.data[i3] += (r / total - data[i3]) * a;
      out.data[i3 + 1] += (gg / total - data[i3 + 1]) * a;
      out.data[i3 + 2] += (b / total - data[i3 + 2]) * a;
    }
  return out;
}
