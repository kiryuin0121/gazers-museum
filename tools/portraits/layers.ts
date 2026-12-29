// 頭部の絵と顔の点から目の層を作り、画像に書き出す（確認用）
// 使い方: bun tools/portraits/layers.ts <仮装の id> <頭部の絵.png> <頭部の点.json> <写真の点.json> <出力フォルダ>
// 点のファイルは tools/portraits/landmarks.py が書き出す
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { buildPortrait } from "@/lib/portrait/build";
import type { Costume } from "@/lib/portrait/costume";
import { readImage, readMask, writePng } from "./image-files";

const [id, headFile, headPoints, photoPoints, out] = process.argv.slice(2);
const costume = JSON.parse(
  await readFile(`services/portrait/costumes/${id}/costume.json`, "utf8"),
) as Costume;
const points = async (file: string) =>
  new Float32Array(JSON.parse(await readFile(file, "utf8")));
const base = await readImage(`public/costumes/${id}/base.webp`);
const input = {
  id: "check",
  costume,
  base,
  mask: await readMask(`public/costumes/${id}/mask.webp`, base),
  cracks: await readMask(`public/costumes/${id}/cracks.webp`, base),
  head: await readImage(headFile),
  headPoints: await points(headPoints),
  photoPoints: await points(photoPoints),
};
const started = Date.now();
const built = buildPortrait(input);
console.log(`${Date.now() - started}ms`, JSON.stringify(built.quality));
console.log("縦の範囲", JSON.stringify(built.painting.gazeRangeY));
for (const {
  lids: _,
  upper: _u,
  lower: _l,
  closed: _c,
  ...eye
} of built.shapes)
  console.log(JSON.stringify(eye));
for (const eye of built.painting.eyes)
  console.log(eye.side, eye.safeRange, eye.highlightLayer);
await mkdir(out, { recursive: true });
await writeFile(`${out}/shapes.json`, JSON.stringify(built.shapes));
for (const [name, image] of Object.entries(built.images))
  await writePng(image, `${out}/${name}.png`);
