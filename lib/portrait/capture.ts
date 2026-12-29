import type { FacePoints } from "./faceMesh";
import {
  PHOTO_SIZE,
  type PhotoCondition,
  type PhotoIssue,
  photoCrop,
} from "./photo";
import type { Studio } from "./studio";

export type CapturedPhoto = { photo: Blob; points: FacePoints };
export type CaptureResult =
  | { issue: PhotoIssue; captured: null }
  | { issue: null; captured: CapturedPhoto };

// 選んだ写真の、顔を探すときの長辺の上限（px）
const MAX_SOURCE = 3000;

type Source = {
  image: CanvasImageSource;
  width: number;
  height: number;
  // 写し取った後に手放す（元の大きさの写真は、展開すると数百 MB になる）
  close?: () => void;
};

export async function fileSource(file: File): Promise<Source> {
  const image = await createImageBitmap(file, {
    imageOrientation: "from-image",
  });
  return {
    image,
    width: image.width,
    height: image.height,
    close: () => image.close(),
  };
}

export function videoSource(video: HTMLVideoElement): Source {
  return { image: video, width: video.videoWidth, height: video.videoHeight };
}

// 使い終えた canvas の画素を手放す。案内中は 1 秒に何枚も作り、iOS の Safari は canvas の合計の大きさに上限がある
function discard(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

// 1 枚を調べ、条件を満たしていれば、頭の周りだけを切り出した JPEG にする。
// 描き直した JPEG なので、撮影の場所や日時などの情報は残らない
export async function capture(
  studio: Studio,
  source: Source,
  condition: PhotoCondition,
): Promise<CaptureResult> {
  const scale = Math.min(1, MAX_SOURCE / Math.max(source.width, source.height));
  // 映像は動き続けるので、調べる 1 コマを先に写し取る
  const frame = document.createElement("canvas");
  frame.width = Math.round(source.width * scale);
  frame.height = Math.round(source.height * scale);
  frame
    .getContext("2d")
    ?.drawImage(source.image, 0, 0, frame.width, frame.height);
  source.close?.();
  const { issue, points } = await studio.look(
    await createImageBitmap(frame),
    condition,
  );
  if (issue || !points) {
    discard(frame);
    return { issue: issue ?? "none", captured: null };
  }

  const box = photoCrop(points, frame.width, frame.height);
  const k = Math.min(1, PHOTO_SIZE.height / box.height);
  const out = document.createElement("canvas");
  out.width = Math.round(box.width * k);
  out.height = Math.round(box.height * k);
  const context = out.getContext("2d");
  if (!context) throw new Error("写真を書き出せません");
  context.imageSmoothingQuality = "high";
  context.drawImage(
    frame,
    box.x,
    box.y,
    box.width,
    box.height,
    0,
    0,
    out.width,
    out.height,
  );
  discard(frame);
  const photo = await new Promise<Blob>((resolve, reject) =>
    out.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error("写真を書き出せません")),
      "image/jpeg",
      0.92,
    ),
  );
  discard(out);
  return {
    issue: null,
    captured: {
      photo,
      points: points.map((v, i) => (v - (i % 2 === 0 ? box.x : box.y)) * k),
    },
  };
}
