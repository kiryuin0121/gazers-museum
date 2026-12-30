import { connection } from "next/server";
import {
  MAX_PHOTO_BYTES,
  MAX_PHOTOS,
  type PortraitMessage,
} from "@/lib/portrait/protocol";
import { findCostume } from "@/lib/server/portrait/costumes";
import { paintVisitor } from "@/lib/server/portrait/generate";
import { clientOf, ProcessLimiter } from "@/lib/server/portrait/limits";
import { type ImageFile, OpenAiError } from "@/lib/server/portrait/openai";
import {
  portraitEnabled,
  portraitSettings,
} from "@/lib/server/portrait/settings";

// 描き直しまで含めて数分かかる
export const maxDuration = 300;
// 打ち切られる前に、自分で終えて来館者に知らせる
const DEADLINE_MS = 285_000;

const settings = portraitSettings();
const limiter = new ProcessLimiter(settings.perDay, settings.perClientPerDay);
// 写真の確認だけでも少し費用が掛かるので、確かめる回数にも、描く回数より緩い上限を置く
const checks = new ProcessLimiter(
  settings.perDay * 5,
  settings.perClientPerDay * 3,
);

// 制作を受け付けているか
export async function GET() {
  // 環境変数を、ビルドのときではなく動いているときに読む
  await connection();
  return Response.json({ enabled: portraitEnabled() });
}

function refuse(
  status: number,
  reason: "photo" | "limit" | "closed" | "failed",
) {
  const message: PortraitMessage = { type: "rejected", reason };
  return new Response(`${JSON.stringify(message)}\n`, { status });
}

// JPEG だけを受け付ける（端末の側で、撮影の情報を落として JPEG にしてから送る）
async function readPhotos(form: FormData): Promise<ImageFile[] | null> {
  const files = form.getAll("photo");
  if (files.length === 0 || files.length > MAX_PHOTOS) return null;
  const photos: ImageFile[] = [];
  for (const file of files) {
    if (!(file instanceof File) || file.size > MAX_PHOTO_BYTES) return null;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    photos.push({ bytes, type: "image/jpeg" });
  }
  return photos;
}

// 写真から、来館者の頭部を描く。写真も絵も、サーバーには保存しない
export async function POST(request: Request) {
  if (!portraitEnabled()) return refuse(503, "closed");
  // ほかのサイトのページから、この費用の掛かる処理を呼べないようにする
  const origin = request.headers.get("origin");
  if (
    !origin ||
    !URL.canParse(origin) ||
    new URL(origin).host !== request.headers.get("host")
  )
    return refuse(403, "closed");
  if (
    // 大きさを書いていない要求も断る
    !(
      Number(request.headers.get("content-length") ?? Number.NaN) <=
      MAX_PHOTOS * MAX_PHOTO_BYTES + 10_000
    )
  )
    return refuse(413, "photo");

  const form = await request.formData().catch(() => null);
  if (!form || form.get("consent") !== "yes") return refuse(400, "failed");
  const costume = await findCostume(String(form.get("costume")));
  if (!costume) return refuse(400, "failed");
  const photos = await readPhotos(form);
  if (!photos) return refuse(400, "photo");

  const client = clientOf(request.headers.get("x-forwarded-for"));
  if (!(await checks.take(client))) return refuse(429, "limit");

  // 来館者が途中でやめたら、まだ始めていない描き直しは行わない
  // （Vercel では、vercel.json の supportsCancellation を有効にしないと中止が届かない）
  const stop = new AbortController();
  const left = AbortSignal.any([request.signal, stop.signal]);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (message: PortraitMessage) =>
        controller.enqueue(encoder.encode(`${JSON.stringify(message)}\n`));
      try {
        const events = paintVisitor(
          costume,
          photos,
          settings,
          // 費用と判定の結果だけを残す。写真・絵・接続元は記録しない
          ({ step, costUsd, passed }) =>
            console.info("[portrait]", step, { costUsd, passed }),
          AbortSignal.any([left, AbortSignal.timeout(DEADLINE_MS)]),
          () => limiter.take(client),
          Date.now() + DEADLINE_MS,
        );
        for await (const event of events)
          send(
            event.type === "painted"
              ? {
                  type: "painted",
                  image: Buffer.from(event.png).toString("base64"),
                }
              : event,
          );
      } catch (error) {
        if (!left.aborted) {
          // ほかの例外の文面には、キーや判定の答えの一部が入りうるので、種類だけを残す
          console.error(
            "[portrait]",
            error instanceof OpenAiError
              ? error.message
              : (error as Error).name,
          );
          send({ type: "rejected", reason: "failed" });
        }
      }
      if (!left.aborted) controller.close();
    },
    cancel() {
      stop.abort();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
