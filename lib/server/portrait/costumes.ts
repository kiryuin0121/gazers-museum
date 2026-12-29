import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Costume, PublicCostume } from "@/lib/portrait/costume";
import type { ImageFile } from "./openai";

// 仮装のフォルダ。1 種類につき 1 つで、名前が id になる
const ROOT = path.join(process.cwd(), "services/portrait/costumes");
const ID = /^[a-z0-9-]+$/;

export async function listCostumes(): Promise<Costume[]> {
  const entries = await readdir(ROOT, { withFileTypes: true });
  const ids = entries
    .filter((entry) => entry.isDirectory() && ID.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  return Promise.all(ids.map(readCostume));
}

async function readCostume(id: string): Promise<Costume> {
  const text = await readFile(path.join(ROOT, id, "costume.json"), "utf8");
  return JSON.parse(text) as Costume;
}

export async function findCostume(id: string): Promise<Costume | null> {
  if (!ID.test(id)) return null;
  return (await listCostumes()).find((costume) => costume.id === id) ?? null;
}

// 画像の編集に渡す、頭部の周りの切り出し（tools/portraits/build-costume.ts が書き出す）
export async function headCropImage(costume: Costume): Promise<ImageFile> {
  const bytes = await readFile(path.join(ROOT, costume.id, "head.png"));
  return { bytes, type: "image/png" };
}

export function toPublic({ prompt: _, ...costume }: Costume): PublicCostume {
  return costume;
}
