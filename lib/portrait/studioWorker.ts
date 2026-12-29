/// <reference lib="webworker" />
// 来館者の絵の制作のうち、端末で行う分（顔の点、写真の条件、頭部の合成、目の層）。
// 数秒かかる計算なので、展示室の描画を止めないように別のスレッドで動かす
import { FaceLandmarker, FilesetResolver } from "@mediapipe/tasks-vision";
import { type BuiltPortrait, buildPortrait } from "./build";
import type { PublicCostume } from "./costume";
import { FACE, type FacePoints, point } from "./faceMesh";
import {
  findIssue,
  mainFace,
  measureFace,
  type PhotoCondition,
  type PhotoIssue,
} from "./photo";
import { encodePng } from "./png";
import { fromRgba8, plane, type Raster, toRgba8 } from "./raster";

const scope = self as unknown as DedicatedWorkerGlobalScope & {
  import?: (url: string) => Promise<unknown>;
};
// lib/tracking/faceWorker.ts と同じ、モジュールの Worker で wasm を読むための読み込み口
scope.import = (url: string) => import(/* webpackIgnore: true */ url);

export type StudioRequest =
  | { type: "init"; wasmBase: string; modelPath: string }
  | { type: "look"; image: ImageBitmap; condition: PhotoCondition }
  | {
      type: "build";
      id: string;
      costume: PublicCostume;
      base: ImageBitmap;
      mask: ImageBitmap;
      cracks: ImageBitmap;
      head: ImageBitmap;
      photoPoints: FacePoints;
    };

export type LookResult = {
  issue: PhotoIssue | null;
  points: FacePoints | null;
};
export type BuildResult = Pick<BuiltPortrait, "painting" | "quality"> & {
  files: Record<string, Blob>;
};

let landmarker: FaceLandmarker | null = null;

// 重なって頼まれても、1 つずつ順に答える
let queue: Promise<void> = Promise.resolve();
scope.onmessage = (
  event: MessageEvent<{ call: number; request: StudioRequest }>,
) => {
  const { call, request } = event.data;
  queue = queue.then(async () => {
    try {
      scope.postMessage({ call, result: await answer(request) });
    } catch (error) {
      scope.postMessage({ call, error: (error as Error).message });
    }
  });
};

async function answer(request: StudioRequest) {
  if (request.type === "init") {
    if (landmarker) return null;
    const fileset = await FilesetResolver.forVisionTasks(request.wasmBase);
    landmarker = await FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: request.modelPath, delegate: "CPU" },
      runningMode: "IMAGE",
      numFaces: 2,
      canvas: new OffscreenCanvas(1, 1),
    });
    return null;
  }
  if (request.type === "look") return look(request.image, request.condition);
  return build(request);
}

function detect(image: ImageBitmap): FacePoints[] {
  if (!landmarker) throw new Error("顔の検出の準備ができていません");
  return landmarker.detect(image).faceLandmarks.map((face) => {
    const points = new Float32Array(face.length * 2);
    face.forEach((p, i) => {
      points[i * 2] = p.x * image.width - 0.5;
      points[i * 2 + 1] = p.y * image.height - 0.5;
    });
    return points;
  });
}

function pixels(
  image: ImageBitmap,
  from = { x: 0, y: 0, width: image.width, height: image.height },
  width = image.width,
  height = image.height,
): Raster {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("画像を読めません");
  context.imageSmoothingQuality = "high";
  context.drawImage(
    image,
    from.x,
    from.y,
    from.width,
    from.height,
    0,
    0,
    width,
    height,
  );
  return fromRgba8(
    context.getImageData(0, 0, width, height).data,
    width,
    height,
  );
}

function look(image: ImageBitmap, condition: PhotoCondition): LookResult {
  const faces = detect(image);
  let measured: ReturnType<typeof measureFace> | null = null;
  const { points: p } = mainFace(faces);
  if (p) {
    const [left] = point(p, FACE.imageLeft);
    const [right] = point(p, FACE.imageRight);
    const [, top] = point(p, FACE.forehead);
    const [, bottom] = point(p, FACE.chin);
    const x = Math.max(0, left);
    const y = Math.max(0, top);
    const width = Math.min(image.width, right) - x;
    const height = Math.min(image.height, bottom) - y;
    if (width > 8 && height > 8)
      measured = measureFace(
        pixels(
          image,
          { x, y, width, height },
          160,
          Math.round((160 * height) / width),
        ),
      );
  }
  const issue = findIssue(faces, image, measured, condition);
  image.close();
  return { issue, points: p };
}

async function build(
  request: Extract<StudioRequest, { type: "build" }>,
): Promise<BuildResult> {
  const { base, mask, cracks, head } = request;
  const faces = detect(head);
  if (faces.length !== 1) throw new Error("描いた絵から顔が見つかりません");
  const basePixels = pixels(base);
  const grey = (image: ImageBitmap) => {
    const source = pixels(image, undefined, base.width, base.height);
    const out = plane(base.width, base.height);
    for (let i = 0; i < out.data.length; i++) out.data[i] = source.data[i * 3];
    return out;
  };
  const built = buildPortrait({
    id: request.id,
    costume: request.costume,
    base: basePixels,
    mask: grey(mask),
    cracks: grey(cracks),
    head: pixels(head),
    headPoints: faces[0],
    photoPoints: request.photoPoints,
  });
  for (const image of [base, mask, cracks, head]) image.close();
  const files: Record<string, Blob> = {};
  for (const [name, image] of Object.entries(built.images))
    files[name] =
      name === "base" ? await encodePhoto(image) : await encodePng(image);
  return { painting: built.painting, quality: built.quality, files };
}

// 絵の全体は大きいので WebP にする（書き出せないブラウザでは PNG になる）
async function encodePhoto(image: Raster): Promise<Blob> {
  const canvas = new OffscreenCanvas(image.width, image.height);
  canvas
    .getContext("2d")
    ?.putImageData(
      new ImageData(toRgba8(image), image.width, image.height),
      0,
      0,
    );
  return canvas.convertToBlob({ type: "image/webp", quality: 0.95 });
}
