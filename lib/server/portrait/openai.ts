const BASE = "https://api.openai.com/v1";
// 画像の生成は 1〜3 分かかる
const IMAGE_TIMEOUT_MS = 280_000;
const JUDGE_TIMEOUT_MS = 90_000;

// 100 万トークンあたりの単価（ドル。2026-12-28 に公式の料金表で確認）。費用の記録に使う
const IMAGE_PRICE = { imageOut: 30, imageIn: 8, textIn: 5 };

export type ImageFile = { bytes: Uint8Array; type: string };

export class OpenAiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    // 応答の本文は、来館者にもログにも出さない（写真に関わる内容が入りうる）
    super(`OpenAI ${status} ${code}`);
  }
}

function apiKey(): string {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("OPENAI_API_KEY がありません");
  return key;
}

async function failure(response: Response): Promise<OpenAiError> {
  const body = await response.json().catch(() => null);
  return new OpenAiError(
    response.status,
    String(body?.error?.code ?? body?.error?.type ?? "unknown"),
  );
}

export async function editImage(options: {
  model: string;
  prompt: string;
  images: ImageFile[];
  size: string;
  quality: string;
  signal?: AbortSignal;
}): Promise<{ png: Uint8Array; costUsd: number }> {
  const form = new FormData();
  form.set("model", options.model);
  form.set("prompt", options.prompt);
  form.set("size", options.size);
  form.set("quality", options.quality);
  form.set("output_format", "png");
  options.images.forEach((image, i) => {
    form.append(
      "image[]",
      new Blob([image.bytes as Uint8Array<ArrayBuffer>], { type: image.type }),
      `${i}.${image.type.split("/")[1]}`,
    );
  });
  const timeout = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
  const response = await fetch(`${BASE}/images/edits`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey()}` },
    body: form,
    signal: options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout,
  });
  if (!response.ok) throw await failure(response);
  const body = await response.json();
  const usage = body.usage ?? {};
  const input = usage.input_tokens_details ?? {};
  return {
    png: Buffer.from(body.data[0].b64_json, "base64"),
    costUsd:
      ((usage.output_tokens ?? 0) * IMAGE_PRICE.imageOut +
        (input.image_tokens ?? 0) * IMAGE_PRICE.imageIn +
        (input.text_tokens ?? 0) * IMAGE_PRICE.textIn) /
      1e6,
  };
}

type LookOptions = {
  model: string;
  instructions: string;
  images: { label: string; image: ImageFile }[];
  name: string;
  schema: Record<string, unknown>;
  signal?: AbortSignal;
};
type Look<T> = { answer: T; tokens: { input: number; output: number } };

// 画像を見て、決まった形（JSON スキーマ）で答えさせる。
// 通信の途切れや API の一時的な不調で、描いた絵（1 枚 約 $0.1）を無駄にしないよう、1 回だけやり直す
export async function lookAt<T>(options: LookOptions): Promise<Look<T>> {
  try {
    return await lookOnce<T>(options);
  } catch (error) {
    const refused =
      error instanceof OpenAiError &&
      error.status < 500 &&
      error.status !== 429;
    if (options.signal?.aborted || refused) throw error;
    return lookOnce<T>(options);
  }
}

async function lookOnce<T>(options: LookOptions): Promise<Look<T>> {
  const timeout = AbortSignal.timeout(JUDGE_TIMEOUT_MS);
  const response = await fetch(`${BASE}/responses`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: options.model,
      // 送った写真と答えを、API の側に保存させない
      store: false,
      instructions: options.instructions,
      input: [
        {
          role: "user",
          content: options.images.flatMap(({ label, image }) => [
            { type: "input_text", text: label },
            {
              type: "input_image",
              detail: "high",
              image_url: `data:${image.type};base64,${Buffer.from(image.bytes).toString("base64")}`,
            },
          ]),
        },
      ],
      text: {
        format: {
          type: "json_schema",
          name: options.name,
          strict: true,
          schema: options.schema,
        },
      },
    }),
    signal: options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout,
  });
  if (!response.ok) throw await failure(response);
  const body = await response.json();
  type Item = { type: string; content?: { type: string; text?: string }[] };
  const text = (body.output as Item[])
    .flatMap((item) => item.content ?? [])
    .find((part) => part.type === "output_text")?.text;
  if (!text) throw new OpenAiError(502, "no_answer");
  return {
    answer: JSON.parse(text) as T,
    tokens: {
      input: body.usage?.input_tokens ?? 0,
      output: body.usage?.output_tokens ?? 0,
    },
  };
}
