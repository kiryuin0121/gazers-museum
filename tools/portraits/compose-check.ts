// 描き替えた頭部を原画に戻した絵を書き出す（確認用。費用は掛からない）
// 使い方: bun tools/portraits/compose-check.ts <仮装の id> <頭部の絵.png> <出力.png>
import { readFile } from "node:fs/promises";
import { composeHead } from "@/lib/portrait/compose";
import type { Costume } from "@/lib/portrait/costume";
import { readImage, readMask, writePng } from "./image-files";

const [id, head, out] = process.argv.slice(2);
const costume = JSON.parse(
  await readFile(`services/portrait/costumes/${id}/costume.json`, "utf8"),
) as Costume;
const base = await readImage(`public/costumes/${id}/base.webp`);
const mask = await readMask(`public/costumes/${id}/mask.webp`, base);
const k = base.width / costume.size.width;
const started = Date.now();
const result = composeHead(base, await readImage(head), mask, {
  x: costume.headCrop.x * k,
  y: costume.headCrop.y * k,
  size: costume.headCrop.size * k,
});
console.log(result.fit, `${Date.now() - started}ms`);
await writePng(result.image, out);
