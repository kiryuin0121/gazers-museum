import type { Costume } from "@/lib/portrait/costume";
import { headCropImage } from "./costumes";
import {
  checkPhotos,
  checkPortrait,
  type PortraitCheck,
  passes,
} from "./judge";
import { editImage, type ImageFile } from "./openai";
import { headPrompt, revisionPrompt } from "./prompt";
import type { PortraitSettings } from "./settings";

export type RejectReason = "minor" | "photo" | "likeness";

export type GenerateEvent =
  | { type: "stage"; stage: "checking" | "painting" | "inspecting" }
  | { type: "painted"; png: Uint8Array }
  | { type: "rejected"; reason: RejectReason };

// 1 回の利用で起きたこと（写真や名前は含まない）。費用の記録と調整に使う
export type GenerateLog = (entry: {
  step: string;
  costUsd?: number;
  tokens?: { input: number; output: number };
  photo?: { adult: boolean; usable: boolean };
  check?: PortraitCheck;
  passed?: boolean;
}) => void;

// 写真から、来館者の頭部に描き替えた切り出しを作る。
// 1 枚ずつ作って判定し、合格したら止める。上限まで作って合格しなければ、妥協して展示せずに断る
export async function* paintVisitor(
  costume: Costume,
  photos: ImageFile[],
  settings: PortraitSettings,
  log: GenerateLog,
  signal?: AbortSignal,
  // この時刻（ミリ秒）までに終わりそうになければ、描き直しを始めない
  deadline = Number.POSITIVE_INFINITY,
  // 手元の確認用: 判定で落ちた絵も含めて受け取る（tools/portraits/try.ts）
  onImage?: (png: Uint8Array, attempt: number) => Promise<void>,
): AsyncGenerator<GenerateEvent> {
  yield { type: "stage", stage: "checking" };
  const photo = await checkPhotos(settings.judgeModel, photos, signal);
  const { adult, onePerson, livePhoto, usable } = photo.answer;
  log({
    step: "写真の確認",
    tokens: photo.tokens,
    photo: { adult, usable: usable && onePerson && livePhoto },
  });
  if (!adult) return yield { type: "rejected", reason: "minor" };
  if (!onePerson || !livePhoto || !usable)
    return yield { type: "rejected", reason: "photo" };

  const original = await headCropImage(costume);
  // 前の絵と、その直す所
  let took = 0;
  let before: { painted: ImageFile; fixes: string[] } | null = null;
  for (let attempt = 0; attempt < settings.maxImages; attempt++) {
    const started = Date.now();
    if (attempt > 0 && started + took * 1.3 > deadline) break;
    yield { type: "stage", stage: "painting" };
    const { png, costUsd } = await editImage({
      model: settings.imageModel,
      prompt: before
        ? revisionPrompt(costume, photos.length, before.fixes)
        : headPrompt(costume, photos.length),
      images: [before?.painted ?? original, ...photos],
      size: `${settings.imageSize}x${settings.imageSize}`,
      quality: settings.imageQuality,
      signal,
    });
    log({ step: `制作 ${attempt + 1} 枚目`, costUsd });
    await onImage?.(png, attempt + 1);
    yield { type: "stage", stage: "inspecting" };
    const painted: ImageFile = { bytes: png, type: "image/png" };
    const check = await checkPortrait(
      settings.judgeModel,
      photos,
      original,
      painted,
      signal,
    );
    const passed = passes(check.answer);
    log({
      step: `判定 ${attempt + 1} 枚目`,
      tokens: check.tokens,
      check: check.answer,
      passed,
    });
    if (passed) return yield { type: "painted", png };
    took = Date.now() - started;
    const { fixes, likeness } = check.answer;
    // 別人に見える絵は、直さずに描き直す
    before =
      likeness === "different" || fixes.length === 0
        ? null
        : { painted, fixes: fixes.slice(0, 4) };
  }
  yield { type: "rejected", reason: "likeness" };
}
