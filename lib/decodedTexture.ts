import { type RootState, useLoader, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo } from "react";
import { ImageBitmapLoader, Texture, TextureLoader } from "three";
import { loadWithRetry } from "@/lib/loadRetry";

// 画像を別のスレッドで展開（デコード）してから渡すテクスチャの読み込み。
// <img> のままだと、ブラウザは GPU へ送る瞬間（copyExternalImageToTexture）に展開し、
// メインのスレッドが止まる（展示室の画像で合計約 2 秒）。img.decode() で前もって展開しても、
// Chrome は結果を保たないので効かなかった。ImageBitmap は展開した結果を持ち続ける。
// WebGPU は送るときに上下を返せる（flipY）。WebGL2 は ImageBitmap の上下を返せないので <img> のまま
class DecodedTextureLoader extends TextureLoader {
  bitmap = false;

  load(
    url: string,
    onLoad?: (texture: Texture<HTMLImageElement>) => void,
    onProgress?: (event: ProgressEvent) => void,
    onError?: (error: unknown) => void,
  ): Texture<HTMLImageElement> {
    if (!this.bitmap) {
      let first: Texture<HTMLImageElement> | undefined;
      loadWithRetry(
        url,
        (fail) => {
          const texture = super.load(url, onLoad, onProgress, fail);
          first ??= texture;
        },
        onError,
      );
      return first as unknown as Texture<HTMLImageElement>;
    }
    const texture = new Texture<HTMLImageElement>();
    releaseAfterUpload(texture);
    const loader = new ImageBitmapLoader(this.manager);
    // <img> と同じ結果にする: アルファは乗算しない、色の変換はブラウザの既定
    loader.setOptions({
      imageOrientation: "none",
      premultiplyAlpha: "none",
      colorSpaceConversion: "default",
    });
    loader.setCrossOrigin(this.crossOrigin);
    loader.setPath(this.path);
    loadWithRetry(
      url,
      (fail) =>
        loader.load(
          url,
          (bitmap) => {
            texture.image = bitmap as unknown as HTMLImageElement;
            texture.needsUpdate = true;
            onLoad?.(texture);
          },
          onProgress,
          fail,
        ),
      onError,
    );
    return texture;
  }
}

// 端末の中で作った画像の、読んだときの URL の組とテクスチャ（控えの鍵は URL の組なので、手放すときも同じ組で渡す）
const blobLoads = new Map<
  string,
  { urls: string | string[]; textures: Texture[] }
>();

// もう使わない画像を、読み込みの控えと GPU から外す（来館者が外した絵。URL ごとに控えが残り続けるため）
export function releaseTextures(urls: string[]) {
  for (const [key, load] of blobLoads) {
    if (![load.urls].flat().some((url) => urls.includes(url))) continue;
    blobLoads.delete(key);
    useLoader.clear(DecodedTextureLoader, load.urls);
    for (const texture of load.textures) {
      texture.dispose();
      const image: unknown = texture.image;
      if (image instanceof ImageBitmap) image.close();
    }
  }
}

// GPU へ送り終えたら、展開した画像（幅 × 高さ × 4 バイト）を手放す。
// 持ち続けると、GPU の分とは別に全部の絵で約 350MB になり、メモリの少ないスマホを圧迫する（2026-12-29）。
// 大きさだけは残す（three が読む）。中身はもう無いので、送り直しはしない（dataReady）
export function releaseAfterUpload(texture: Texture) {
  texture.onUpdate = () => {
    const image: unknown = texture.image;
    if (typeof ImageBitmap === "undefined" || !(image instanceof ImageBitmap))
      return;
    const { width, height } = image;
    texture.source.data = { width, height };
    texture.source.dataReady = false;
    image.close();
  };
}

type Renderer = RootState["gl"];

// WebGPU のときだけ ImageBitmap で読む
function setup(gl: Renderer) {
  const webgpu = Boolean(
    (gl as unknown as { backend?: { isWebGPUBackend?: boolean } }).backend
      ?.isWebGPUBackend,
  );
  return (loader: unknown) => {
    (loader as DecodedTextureLoader).bitmap = webgpu;
  };
}

// 先に読み始める（待たない）。input は、使う側と同じ組で渡す
export function preloadDecodedTexture(gl: Renderer, input: string | string[]) {
  useLoader.preload(DecodedTextureLoader, input, setup(gl));
}

// 読み終わるまで待つだけ（GPU へは送らない）
export function useLoadedTextures(input: string | string[]) {
  const gl = useThree((state) => state.gl);
  return useLoader(DecodedTextureLoader, input, setup(gl));
}

// drei の useTexture と同じ使い方（1 枚・配列・名前付き）。読み込んだら GPU へ先に送っておく
type Input = string | string[] | Record<string, string>;
type Output<T extends Input> = T extends string
  ? Texture
  : T extends string[]
    ? Texture[]
    : { [K in keyof T]: Texture };

export function useDecodedTexture<T extends Input>(
  input: T,
  onLoad?: (textures: Output<T>) => void,
): Output<T> {
  const gl = useThree((state) => state.gl);
  const keyed = typeof input === "object" && !Array.isArray(input);
  const urls = keyed ? Object.values(input) : input;
  const loaded = useLoadedTextures(urls as string | string[]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 中身は loaded で決まる（input は毎回新しい物）
  const textures = useMemo(() => {
    if (!keyed) return loaded;
    const list = loaded as Texture[];
    return Object.fromEntries(
      Object.keys(input).map((key, i) => [key, list[i]]),
    );
  }, [loaded, keyed]) as Output<T>;
  // biome-ignore lint/correctness/useExhaustiveDependencies: drei と同じく、読み込んだときに 1 回
  useLayoutEffect(() => {
    onLoad?.(textures);
  }, [onLoad]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: urls は loaded と一緒に変わる
  useEffect(() => {
    const list = Array.isArray(loaded) ? loaded : [loaded];
    for (const texture of list) gl.initTexture(texture);
    // 後で手放す物（端末の中で作った画像）だけを覚えておく
    const names = urls as string | string[];
    if ([names].flat().some((url) => url.startsWith("blob:")))
      blobLoads.set([names].flat().join(" "), { urls: names, textures: list });
  }, [gl, loaded]);
  return textures;
}
