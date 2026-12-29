import {
  type Material,
  type Mesh,
  PMREMGenerator,
  type RenderTarget,
  type Scene,
  type Texture,
  type WebGPURenderer,
} from "three/webgpu";
import {
  createGalleryEnvironmentScene,
  createVarnishEnvironmentScene,
} from "@/lib/galleryEnvironment";

// 映り込み用の環境（PMREM）。gallery は部屋全体、varnish は絵のニスの層だけが映す。
// 描画の装置ごとに 1 回だけ作り、部屋・隣の部屋・すべての絵で共有する。
// コンポーネントの useMemo で作ると、素材を待って（Suspense）描き直すたびに作り直され、
// 前の物は片付けられずに GPU に残る（16 個、約 136MB になっていた。2026-12-29）
type EnvironmentTargets = { gallery: RenderTarget; varnish: RenderTarget };

const made = new WeakMap<WebGPURenderer, EnvironmentTargets>();

export function environmentMap(
  gl: WebGPURenderer,
  name: keyof EnvironmentTargets,
): Texture {
  let targets = made.get(gl);
  if (!targets) {
    targets = createTargets(gl);
    made.set(gl, targets);
  }
  return targets[name].texture;
}

// 2 つをまとめて作り、作るときだけ使う物（途中の描画先と、写した部屋）は最後に片付ける。
// 1 つごとに片付けると、共通のシェーダーも捨てられて、2 つ目で作り直しになる
function createTargets(gl: WebGPURenderer): EnvironmentTargets {
  const pmrem = new PMREMGenerator(gl);
  const scenes = [
    createGalleryEnvironmentScene(),
    createVarnishEnvironmentScene(),
  ];
  const [gallery, varnish] = scenes.map((scene) =>
    pmrem.fromScene(scene, 0.02),
  );
  pmrem.dispose();
  for (const scene of scenes) disposeScene(scene);
  return { gallery, varnish };
}

function disposeScene(scene: Scene) {
  scene.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    (mesh.material as Material).dispose();
  });
}
