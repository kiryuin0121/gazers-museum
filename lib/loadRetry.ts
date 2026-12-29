import { useGLTF } from "@react-three/drei";

// 素材の読み込みの失敗を、少し待ってからやり直す。
// 1 つでも失敗したままだと、画面の全体がエラーの表示（This page couldn't load）に変わる
const RETRY_DELAYS_MS = [800, 2500];

export function loadWithRetry(
  url: string,
  attempt: (onError: (error: unknown) => void) => void,
  onError?: (error: unknown) => void,
  tries = 0,
) {
  attempt((error) => {
    // 端末の中の画像（blob:）は、通信の失敗ではないので、やり直しても同じ
    const delay = url.startsWith("blob:") ? undefined : RETRY_DELAYS_MS[tries];
    if (delay === undefined) onError?.(error);
    else
      setTimeout(() => loadWithRetry(url, attempt, onError, tries + 1), delay);
  });
}

type GltfLoader = Parameters<
  NonNullable<Parameters<typeof useGLTF.preload>[3]>
>[0];
const patched = new WeakSet<object>();

// R3F はローダーを 1 つ作って使い回すので、差し替えは 1 回だけ
function retrying(loader: GltfLoader) {
  if (patched.has(loader)) return;
  patched.add(loader);
  const load = loader.load.bind(loader);
  loader.load = (url, onLoad, onProgress, onError) =>
    loadWithRetry(
      url,
      (fail) => load(url, onLoad, onProgress, fail),
      onError as ((error: unknown) => void) | undefined,
    );
}

// 形（glb）の読み込み。使い方は drei の useGLTF と同じ
export function useModel(url: string) {
  return useGLTF(url, undefined, undefined, retrying);
}
useModel.preload = (url: string) =>
  useGLTF.preload(url, undefined, undefined, retrying);
