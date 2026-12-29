// 原画・下絵を 1 枚だけ生成する。使い方: node --env-file=.env.local tools/portraits/generate.mjs <jobs/*.json>
// 失敗しても自動でやり直さない（費用を増やさないため）。費用は costs.md に 1 行ずつ足す
import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";

// 100 万トークンあたりの単価（ドル）。2026-12-28 に公式の料金表で確認
const PRICE = { imageOut: 30, imageIn: 8, textIn: 5 };
const COSTS = "tools/portraits/costs.md";
const MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
};

const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error("OPENAI_API_KEY がありません（.env.local）");
const job = JSON.parse(await readFile(process.argv[2], "utf8"));
if (await stat(job.out).catch(() => null))
  throw new Error(`${job.out} はすでにあります。上書きしません`);

const form = new FormData();
form.set("model", "gpt-image-2.6-sunburst");
form.set("prompt", job.prompt.join("\n"));
form.set("size", job.size);
form.set("quality", job.quality);
form.set("output_format", "png");
for (const file of job.images) {
  const type = MIME[extname(file)];
  form.append(
    "image[]",
    new Blob([await readFile(file)], { type }),
    basename(file),
  );
}

const started = Date.now();
// 参考画像が無いときは、編集ではなく新規の生成
const url = `https://api.openai.com/v1/images/${job.images.length ? "edits" : "generations"}`;
const response = await fetch(url, {
  method: "POST",
  headers: job.images.length
    ? { Authorization: `Bearer ${key}` }
    : { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  body: job.images.length ? form : JSON.stringify(Object.fromEntries(form)),
  signal: AbortSignal.timeout(540_000),
});
const body = await response.json();
if (!response.ok) {
  console.error(response.status, body.error?.code, body.error?.message);
  process.exit(1);
}

await mkdir(dirname(job.out), { recursive: true });
await writeFile(job.out, Buffer.from(body.data[0].b64_json, "base64"));
const usage = body.usage ?? {};
const input = usage.input_tokens_details ?? {};
const cost =
  ((usage.output_tokens ?? 0) * PRICE.imageOut +
    (input.image_tokens ?? 0) * PRICE.imageIn +
    (input.text_tokens ?? 0) * PRICE.textIn) /
  1e6;
if (!(await stat(COSTS).catch(() => null)))
  await writeFile(
    COSTS,
    "# 画像生成の費用の記録\n\n単価は公式の料金表、トークン数は応答の `usage`。\n\n| 日付 | 用途 | 画質・寸法 | 出力 | 画像の入力 | 文字の入力 | 費用 | 合否・原因 |\n|---|---|---|---|---|---|---|---|\n",
  );
await appendFile(
  COSTS,
  `| ${new Date().toISOString().slice(0, 10)} | ${job.label} | ${job.quality} ${job.size} | ${usage.output_tokens} | ${input.image_tokens} | ${input.text_tokens} | $${cost.toFixed(4)} | 判定前 |\n`,
);
console.log(
  JSON.stringify(usage),
  `$${cost.toFixed(4)}`,
  `${Math.round((Date.now() - started) / 1000)}秒`,
);
