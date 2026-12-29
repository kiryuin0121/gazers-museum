import { costumeFiles, type PublicCostume } from "./costume";
import type { FacePoints } from "./faceMesh";
import type {
  PortraitFailure,
  PortraitMessage,
  PortraitStage,
} from "./protocol";
import { type PortraitRecord, RECORD_VERSION } from "./store";
import type { Studio } from "./studio";

// 絵の制作を頼んでから、展示できる形になるまで（端末の側の流れ）
export class CommissionError extends Error {
  constructor(readonly reason: PortraitFailure) {
    super(reason);
  }
}

export type CommissionStage = PortraitStage | "framing";

export async function commission(options: {
  studio: Studio;
  costume: PublicCostume;
  // 送る写真（JPEG）と、その中の顔の点
  photo: Blob;
  photoPoints: FacePoints;
  onStage: (stage: CommissionStage) => void;
  signal: AbortSignal;
}): Promise<PortraitRecord> {
  const { studio, costume, photo, photoPoints, onStage, signal } = options;
  // 組み立てに要る素材は、頼む前に読んでおく（絵を受け取った後に通信が切れても、費用と待ち時間を無駄にしない）
  const files = costumeFiles(costume.id);
  const load = async (url: string) => {
    const file = await fetch(url, { signal });
    if (!file.ok) throw new CommissionError("failed");
    return file.blob();
  };
  const parts = await Promise.all([
    load(files.base),
    load(files.mask),
    load(files.cracks),
  ]);
  const form = new FormData();
  form.set("costume", costume.id);
  form.set("consent", "yes");
  form.append("photo", photo, "photo.jpg");
  const response = await fetch("/api/portraits", {
    method: "POST",
    body: form,
    signal,
  });
  const painted = await readPainted(response, onStage);

  onStage("framing");
  const images = await Promise.all(
    [...parts, painted].map((file) => createImageBitmap(file)),
  );
  if (signal.aborted) for (const image of images) image.close();
  signal.throwIfAborted();
  const [base, mask, cracks, head] = images;
  const id = crypto.randomUUID();
  const built = await studio.build({
    id,
    costume,
    base,
    mask,
    cracks,
    head,
    photoPoints,
  });
  signal.throwIfAborted();
  // 位置・顔の比・目の形のどれかが合わない絵は、展示しない
  if (!built.quality.ok) throw new CommissionError("likeness");
  return {
    id,
    version: RECORD_VERSION,
    createdAt: Date.now(),
    costume,
    painting: built.painting,
    files: built.files,
  };
}

async function readPainted(
  response: Response,
  onStage: (stage: PortraitStage) => void,
): Promise<Blob> {
  if (!response.body) throw new CommissionError("failed");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    text += value ?? "";
    const lines = text.split("\n");
    text = lines.pop() ?? "";
    for (const line of lines) {
      let message: PortraitMessage;
      try {
        message = JSON.parse(line);
      } catch {
        throw new CommissionError("failed");
      }
      if (message.type === "stage") onStage(message.stage);
      else if (message.type === "rejected")
        throw new CommissionError(message.reason);
      else {
        const bytes = Uint8Array.from(atob(message.image), (c) =>
          c.charCodeAt(0),
        );
        return new Blob([bytes], { type: "image/png" });
      }
    }
    if (done) throw new CommissionError("failed");
  }
}
