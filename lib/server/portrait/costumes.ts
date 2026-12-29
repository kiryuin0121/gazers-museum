import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Costume } from "@/lib/portrait/costume";
import type { ImageFile } from "./openai";

// 仮装のフォルダ。1 種類につき 1 つで、名前が id になる
const ROOT = path.join(process.cwd(), "services/portrait/costumes");
const ID = /^[a-z0-9-]+$/;

// 頼まれた仮装だけを読む（1 つの設定が壊れていても、ほかの仮装の制作は止めない）
export async function findCostume(id: string): Promise<Costume | null> {
  if (!ID.test(id)) return null;
  let text: string;
  try {
    text = await readFile(path.join(ROOT, id, "costume.json"), "utf8");
  } catch {
    return null;
  }
  return JSON.parse(text) as Costume;
}

// 画像の編集に渡す、頭部の周りの切り出し（tools/portraits/build-costume.ts が書き出す）
export async function headCropImage(costume: Costume): Promise<ImageFile> {
  const bytes = await readFile(path.join(ROOT, costume.id, "head.png"));
  return { bytes, type: "image/png" };
}
