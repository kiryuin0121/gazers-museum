// 自動の判定を、合否の分かっている絵で確かめる（1 回 約 $0.02。画像は作らない）
// 使い方: bun --env-file=.env.local tools/portraits/judge-check.ts <仮装の id> <写真>:<頭部の絵> ...
import { readFile } from "node:fs/promises";
import { findCostume, headCropImage } from "@/lib/server/portrait/costumes";
import { checkPortrait, passes } from "@/lib/server/portrait/judge";
import { portraitSettings } from "@/lib/server/portrait/settings";

const [id, ...pairs] = process.argv.slice(2);
const costume = await findCostume(id);
if (!costume) throw new Error(`仮装 ${id} がありません`);
const original = await headCropImage(costume);
const png = async (file: string) => ({
  bytes: new Uint8Array(await readFile(file)),
  type: "image/png",
});
// 一度に送る量を抑える（1 件 約 10MB）
const next = async (): Promise<void> => {
  const pair = pairs.shift();
  if (!pair) return;
  const [photo, head] = pair.split(":");
  const { answer } = await checkPortrait(
    portraitSettings().judgeModel,
    costume,
    [await png(photo)],
    original,
    await png(head),
  );
  const { likeness, sameHair, sameFullness, paintedFace, defects } = answer;
  console.log(
    head.split("/").pop(),
    passes(answer) ? "合格" : "不合格",
    JSON.stringify({
      likeness,
      sameHair,
      sameFullness,
      paintedFace,
      defects,
    }),
  );
  return next();
};
await Promise.all([next(), next(), next(), next()]);
