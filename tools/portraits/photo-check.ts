// 写真の確認（自動判定）が、描ける写真を断っていないかを確かめる（1 枚 約 $0.01。画像は作らない）
// 使い方: bun --env-file=.env.local tools/portraits/photo-check.ts <写真...>
import sharp from "sharp";
import { checkPhotos } from "@/lib/server/portrait/judge";
import { portraitSettings } from "@/lib/server/portrait/settings";

await Promise.all(
  process.argv.slice(2).map(async (file) => {
    const bytes = await sharp(file)
      .rotate()
      .resize(1024, 1280, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 92 })
      .toBuffer();
    const { answer } = await checkPhotos(portraitSettings().judgeModel, [
      { bytes, type: "image/jpeg" },
    ]);
    const { child, onePerson, livePhoto, usable } = answer;
    const ok = !child && onePerson && livePhoto && usable;
    console.log(file, ok ? "描く" : "断る", JSON.stringify(answer));
  }),
);
