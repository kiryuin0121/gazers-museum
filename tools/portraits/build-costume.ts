// 仮装の原画から、表示用と制作用の素材を作る。
// 使い方（リポジトリのルートで）: bun tools/portraits/build-costume.ts <仮装の id>
//
// 読む物（services/portrait/costumes/<id>/）: costume.json、original.png、mask.png（白 = 来館者に替える範囲）、
//   unfinished-head.png（あれば。頭部が下描きのままの切り出し）
// 書き出す物: 同じフォルダの head.png（画像の編集に渡す切り出し）、public/costumes/<id>/ の base.webp、mask.webp、unfinished.webp
// すべての仮装の一覧を data/costumes.json に書き直す。
// 先に tools/portraits/surface.py を動かしておく（ひびの線を読む）
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { CRACK_DARKNESS } from "@/lib/portrait/build";
import { composeHead } from "@/lib/portrait/compose";
import type { Costume, PublicCostume } from "@/lib/portrait/costume";
import { blur, type Plane, plane, type Raster } from "@/lib/portrait/raster";
import { readImage, readMask, writeWebp } from "./image-files";

// 画像の編集で描く大きさ（lib/server/portrait/settings.ts の imageSize）
const HEAD_PX = 1536;
// 表示用の長辺。いちばん寄っても、画面に映る高さは約 1,300px
const BASE_LONG_SIDE = 1920;

const id = process.argv[2];
const dir = path.join("services/portrait/costumes", id);
const out = path.join("public/costumes", id);
const costume = JSON.parse(
  await readFile(path.join(dir, "costume.json"), "utf8"),
) as Costume;
const { size, headCrop } = costume;
const original = path.join(dir, "original.png");
const meta = await sharp(original).metadata();
if (meta.width !== size.width || meta.height !== size.height)
  throw new Error(`原画の寸法 ${meta.width}x${meta.height} が設定と違います`);
await mkdir(out, { recursive: true });

const scale = BASE_LONG_SIDE / Math.max(size.width, size.height);
const base = {
  width: Math.round(size.width * scale),
  height: Math.round(size.height * scale),
};
await sharp(original)
  .removeAlpha()
  .extract({
    left: headCrop.x,
    top: headCrop.y,
    width: headCrop.size,
    height: headCrop.size,
  })
  .resize(HEAD_PX, HEAD_PX, { kernel: "lanczos3" })
  .png()
  .toFile(path.join(dir, "head.png"));
// ひびの暗い線は、原画・下描きの絵・来館者の頭部（lib/portrait/build.ts）に同じ物を入れる
const cracks = await readMask(path.join(out, "cracks.webp"), base);
const withCracks = (image: Raster) => {
  const data = image.data.slice();
  for (let i = 0; i < cracks.data.length; i++)
    for (let c = 0; c < 3; c++)
      data[i * 3 + c] *= 1 - CRACK_DARKNESS * cracks.data[i];
  return { ...image, data };
};
const plain = await readImage(original, base);
await writeWebp(withCracks(plain), path.join(out, "base.webp"), 94);
await sharp(path.join(dir, "mask.png"))
  .resize(base.width, base.height, { fit: "fill" })
  .greyscale()
  .webp({ lossless: true })
  .toFile(path.join(out, "mask.webp"));

const exists = async (file: string) =>
  Boolean(await stat(file).catch(() => null));
const unfinished = path.join(dir, "unfinished-head.png");
if (await exists(unfinished)) {
  const head = await readImage(unfinished);
  const rect = {
    x: headCrop.x * scale,
    y: headCrop.y * scale,
    size: headCrop.size * scale,
  };
  // 下描きの範囲は頭より広い。まず大きめの範囲を除いて位置を合わせ、
  const grow = (from: Plane, px: number, threshold: number) => {
    const near = blur({ ...from, channels: 1 }, px);
    const grown = plane(base.width, base.height);
    for (let i = 0; i < grown.data.length; i++)
      grown.data[i] = near.data[i] > threshold ? 1 : 0;
    return grown;
  };
  const mask = await readMask(path.join(dir, "mask.png"), base);
  const rough = composeHead(plain, head, grow(mask, 90, 0.05), rect);
  // 次に、原画と違う所だけを下描きの絵にする（手や衣装は原画の画素のまま）
  const changed = plane(base.width, base.height);
  const sample = [0, 0, 0];
  const edge = 14;
  for (let y = Math.ceil(rect.y); y < rect.y + rect.size - 1; y++)
    for (let x = Math.ceil(rect.x); x < rect.x + rect.size - 1; x++) {
      const i = y * base.width + x;
      rough.readHead(x, y, sample);
      const difference = Math.max(
        ...sample.map((v, k) => Math.abs(v - plain.data[i * 3 + k])),
      );
      if (difference > 0.09) changed.data[i] = 1;
    }
  const soft = blur({ ...grow(changed, 5, 0.3), channels: 1 }, 5);
  const area = blur({ ...grow(soft as Plane, 8, 0.08), channels: 1 }, 5);
  for (let y = 0; y < base.height; y++)
    for (let x = 0; x < base.width; x++) {
      // 切り出しの端で途切れないように
      const inside = Math.min(
        x - rect.x,
        rect.x + rect.size - x,
        y - rect.y,
        rect.y + rect.size - y,
      );
      area.data[y * base.width + x] *= Math.min(1, Math.max(0, inside / edge));
    }
  // 下地の見える範囲。仕上がっていくとき、ここにだけ下塗りを入れる
  await sharp(Buffer.from(Uint8Array.from(area.data, (v) => v * 255)), {
    raw: { width: base.width, height: base.height, channels: 1 },
  })
    // なめらかなので、半分の大きさで足りる（GPU のメモリを 1/4 にする）
    .resize(Math.round(base.width / 2), Math.round(base.height / 2))
    .webp({ quality: 90 })
    .toFile(path.join(out, "bare.webp"));
  const composed = composeHead(plain, head, area, rect);
  await writeWebp(
    withCracks(composed.image),
    path.join(out, "unfinished.webp"),
    94,
  );
  console.log("下描きの絵の位置合わせ:", composed.fit);
}
console.log(`${id}: ${base.width}x${base.height}`);

// 画面が最初から読む、仮装の一覧（プロンプトは入れない）。フォルダのある仮装をすべて並べる
const root = "services/portrait/costumes";
const list: PublicCostume[] = [];
for (const entry of (await readdir(root, { withFileTypes: true })).sort(
  (a, b) => a.name.localeCompare(b.name),
)) {
  if (!entry.isDirectory()) continue;
  const text = await readFile(
    path.join(root, entry.name, "costume.json"),
    "utf8",
  );
  const { prompt: _, ...rest } = JSON.parse(text) as Costume;
  list.push(rest);
}
for (const { id: other, physicalSizeCm, frame } of list)
  if (
    frame !== list[0].frame ||
    physicalSizeCm.width !== list[0].physicalSizeCm.width ||
    physicalSizeCm.height !== list[0].physicalSizeCm.height
  )
    throw new Error(`${other} の実寸か額縁が ${list[0].id} と違います`);
await writeFile("data/costumes.json", `${JSON.stringify(list, null, 2)}\n`);
