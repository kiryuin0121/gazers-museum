import { Fn, Loop, uniformArray, uv, vec3, vec4 } from "three/tsl";
import type { Node } from "three/webgpu";

// three.js のピントの深さ（DepthOfFieldNode）の仕上げのぼかしを、周りの画素の平均に替える。
// 元の処理は、赤・緑・青を別々に、周りで一番明るい値を残す。暗い展示室の金の額縁では、
// 1 画素の照り返しが光の粒に広がってきらめき、金の赤と壁の青が合わさって縁が赤紫ににじむ
type DofInternals = {
  setup(builder: unknown): unknown;
  _generateKernels(): { points16: Parameters<typeof uniformArray>[0] };
  _blur64TextureNode: { sample(uvNode: Node): Node<"vec4"> };
  _invSize: Node<"vec2">;
  bokehScaleNode: Node<"float">;
  _blur16Material: { fragmentNode: Node | null; needsUpdate: boolean };
};

export function averageBokeh<T>(dofNode: T): T {
  const node = dofNode as unknown as DofInternals;
  const setup = node.setup.bind(node);
  node.setup = (builder) => {
    const result = setup(builder);
    const points = uniformArray(node._generateKernels().points16);
    node._blur16Material.fragmentNode = Fn(() => {
      const center = node._blur64TextureNode.sample(uv()).toVar();
      const step = node._invSize.mul(node.bokehScaleNode).mul(center.a);
      const sum = vec3(center.rgb).toVar();
      Loop(16, ({ i }) => {
        const offset = step.mul(points.element(i) as unknown as Node<"vec2">);
        sum.addAssign(node._blur64TextureNode.sample(uv().add(offset)).rgb);
      });
      return vec4(sum.div(17), center.a);
    })();
    node._blur16Material.needsUpdate = true;
    return result;
  };
  return dofNode;
}
