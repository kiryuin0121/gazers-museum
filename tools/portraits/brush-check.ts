// 筆の面にまとめる処理の前後を書き出す（確認用）。使い方: bun tools/portraits/brush-check.ts <頭部の絵.png> <出力.png>
import { brushed } from "@/lib/portrait/brush";
import { readImage, writePng } from "./image-files";

const [source, out] = process.argv.slice(2);
const image = await readImage(source);
const started = Date.now();
const result = brushed(image);
console.log(`${Date.now() - started}ms`);
await writePng(result, out);
