import type { Costume } from "@/lib/portrait/costume";
import { headCropImage } from "./costumes";
import {
  checkPhotos,
  checkPortrait,
  merit,
  type PhotoCheck,
  type PortraitCheck,
  passes,
} from "./judge";
import { editImage, type ImageFile, OpenAiError } from "./openai";
import { headPrompt, revisionPrompt } from "./prompt";
import type { PortraitSettings } from "./settings";

export type RejectReason = "minor" | "photo" | "likeness" | "limit";

export type GenerateEvent =
  | { type: "stage"; stage: "checking" | "painting" | "inspecting" }
  | { type: "painted"; png: Uint8Array }
  | { type: "rejected"; reason: RejectReason };

// 1 回の利用で起きたこと（写真や名前は含まない）。費用の記録と調整に使う
export type GenerateLog = (entry: {
  step: string;
  costUsd?: number;
  tokens?: { input: number; output: number };
  photo?: PhotoCheck;
  check?: PortraitCheck;
  passed?: boolean;
}) => void;

// 写真から、来館者の頭部に描き替えた切り出しを作る。
// 1 枚ずつ作って判定し、合格したら止める。上限まで作っても直す所が残ったら、その中で一番良い絵を渡す
// （別人に見える絵と、目を動かせない絵しか無いときだけ断る）
export async function* paintVisitor(
  costume: Costume,
  photos: ImageFile[],
  settings: PortraitSettings,
  log: GenerateLog,
  signal?: AbortSignal,
  // 描き始める前に、1 回分の回数を取る。上限に達していれば false（写真の確認で断ったときは、回数を減らさない）
  reserve: () => Promise<boolean> = async () => true,
  // この時刻（ミリ秒）までに終わりそうになければ、描き直しを始めない
  deadline = Number.POSITIVE_INFINITY,
  // 手元の確認用: 判定で落ちた絵も含めて受け取る（tools/portraits/try.ts）
  onImage?: (png: Uint8Array, attempt: number) => Promise<void>,
): AsyncGenerator<GenerateEvent> {
  yield { type: "stage", stage: "checking" };
  const photo = await checkPhotos(settings.judgeModel, photos, signal);
  const { child, onePerson, livePhoto, usable } = photo.answer;
  log({
    step: "写真の確認",
    tokens: photo.tokens,
    photo: photo.answer,
  });
  if (child) return yield { type: "rejected", reason: "minor" };
  if (!onePerson || !livePhoto || !usable)
    return yield { type: "rejected", reason: "photo" };
  if (!(await reserve())) return yield { type: "rejected", reason: "limit" };

  const original = await headCropImage(costume);
  let took = 0;
  // 前の絵と、その直す所
  let before: { painted: ImageFile; fixes: string[] } | null = null;
  // 合格しなかった絵のうち、一番良いもの
  let best: { png: Uint8Array; merit: number } | null = null;
  for (let attempt = 0; attempt < settings.maxImages; attempt++) {
    const started = Date.now();
    if (attempt > 0 && started + took * 1.3 > deadline) break;
    try {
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
        costume,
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
      const value = merit(check.answer);
      if (value !== null && (!best || value > best.merit))
        best = { png, merit: value };
      took = Date.now() - started;
      const { fixes, likeness } = check.answer;
      // 別人に見える絵は、直さずに描き直す
      before =
        likeness === "different" || fixes.length === 0
          ? null
          : { painted, fixes: fixes.slice(0, 4) };
    } catch (error) {
      // 描き直しの途中で失敗しても、前の絵を渡せるなら渡す
      if (best) break;
      // 画像の生成の側が、この写真を受け付けなかった
      if (error instanceof OpenAiError && error.code === "moderation_blocked")
        return yield { type: "rejected", reason: "photo" };
      throw error;
    }
  }
  if (best) return yield { type: "painted", png: best.png };
  yield { type: "rejected", reason: "likeness" };
}
