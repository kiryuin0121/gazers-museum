// 本番と同じ処理で、手元の写真から来館者の頭部を描いて確かめる（費用が掛かる）。
// 使い方: bun tools/portraits/try.ts <仮装の id> <出力の名前> <正面の写真> [左右の写真...]
// 出力: assets-src/portraits/out/<名前>-<枚目>.png と、判定の内容 <名前>.json。費用は costs.md に足す
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { findCostume } from "@/lib/server/portrait/costumes";
import { paintVisitor } from "@/lib/server/portrait/generate";
import type * as openai from "@/lib/server/portrait/openai";
import { portraitSettings } from "@/lib/server/portrait/settings";

const [id, name, ...files] = process.argv.slice(2);
const costume = await findCostume(id);
if (!costume) throw new Error(`仮装 ${id} がありません`);
const photos: openai.ImageFile[] = await Promise.all(
  files.map(async (file) => ({
    // 画面から送るときと同じ大きさ・形式にそろえる（lib/portrait/photo.ts）
    bytes: await sharp(file)
      .rotate()
      .resize(1024, 1280, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 92 })
      .toBuffer(),
    type: "image/jpeg",
  })),
);
const settings = portraitSettings();
const OUT = "assets-src/portraits/out";
await mkdir(OUT, { recursive: true });
const entries: unknown[] = [];
const started = Date.now();
for await (const event of paintVisitor(
  costume,
  photos,
  settings,
  async (entry) => {
    entries.push(entry);
    console.log(
      Math.round((Date.now() - started) / 1000),
      "秒",
      JSON.stringify(entry),
    );
    if (entry.costUsd)
      await appendFile(
        "tools/portraits/costs.md",
        `| ${new Date().toISOString().slice(0, 10)} | 差し替え ${name} ${entry.step} | ${settings.imageQuality} ${settings.imageSize}x${settings.imageSize} | | | | $${entry.costUsd.toFixed(4)} | ${name}.json |\n`,
      );
  },
  undefined,
  undefined,
  undefined,
  async (png, attempt) => writeFile(`${OUT}/${name}-${attempt}.png`, png),
))
  if (event.type !== "painted") console.log(JSON.stringify(event));
await writeFile(`${OUT}/${name}.json`, JSON.stringify(entries, null, 2));
