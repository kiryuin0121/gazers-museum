import {
  clamp,
  Fn,
  float,
  Loop,
  max,
  min,
  mix,
  outputStruct,
  property,
  smoothstep,
  texture,
  uniformArray,
  uv,
  vec3,
  vec4,
} from "three/tsl";
import type { Node, Texture } from "three/webgpu";

// この距離（cm）より近い物は、近い分だけぼけを大きくする。倍率の上限
const CLOSE_CM = 330;
const CLOSE_GAIN = 1.6;

// three.js のピントの深さ（DepthOfFieldNode）の仕上げのぼかしを、周りの画素の平均に替える。
// 元の処理は、赤・緑・青を別々に、周りで一番明るい値を残す。暗い展示室の金の額縁では、
// 1 画素の照り返しが光の粒に広がってきらめき、金の赤と壁の青が合わさって縁が赤紫ににじむ
type DofInternals = {
  setup(builder: unknown): unknown;
  _generateKernels(): { points16: Parameters<typeof uniformArray>[0] };
  _blur64TextureNode: { sample(uvNode: Node): Node<"vec4"> };
  _invSize: Node<"vec2">;
  bokehScaleNode: Node<"float">;
  viewZNode: Node<"float">;
  focusDistanceNode: Node<"float">;
  focalLengthNode: Node<"float">;
  _CoCMaterial: {
    colorNode: Node | null;
    outputNode: Node | null;
    needsUpdate: boolean;
  };
  textureNode: { sample(uvNode: Node): Node<"vec4"> };
  _CoCRT: { textures: Texture[] };
  _blur16NearTextureNode: { sample(uvNode: Node): Node<"vec4"> };
  _blur16FarTextureNode: { sample(uvNode: Node): Node<"vec4"> };
  _compositeMaterial: { fragmentNode: Node | null; needsUpdate: boolean };
  _blur16Material: { fragmentNode: Node | null; needsUpdate: boolean };
};

//
// extra は、合焦面からの距離に足す分（cm）。同じ距離にある物も、場所によってぼかせる。
// 元の処理は、合焦面より手前か奥かの片方だけにぼけの量を入れる。足した分があると、絵が合焦面をまたぐ所で
// 手前と奥が切り替わり、鮮明な筋が残る。そこで、奥のぼけは手前の物にも入れ（続いた 1 枚になる）、
// 手前のぼけは、本当に手前にある分だけを重ねる
export function averageBokeh<T>(dofNode: T, extra: Node<"float">): T {
  const node = dofNode as unknown as DofInternals;
  const setup = node.setup.bind(node);
  node.setup = (builder) => {
    const result = setup(builder);
    const near = property("float");
    const far = property("float");
    node._CoCMaterial.colorNode = Fn(() => {
      const signed = node.viewZNode.negate().sub(node.focusDistanceNode);
      const range = node.focalLengthNode;
      // 足した分がある所では、手前のぼけを重ねない。合焦面に近い物では、手前のぼけは弱い（鮮明に近い）ので、
      // 上に重なると、足したぼけを薄めてしまう
      const added = clamp(extra.div(range), 0, 1);
      near.assign(
        smoothstep(0, range, max(signed.negate(), 0)).mul(
          float(1).sub(smoothstep(0, 0.3, added)),
        ),
      );
      // 近くで大きく写る物は、同じ大きさのぼけでは中身が読めるので、近いほど大きくぼかす（足した分があるときだけ）
      const close = clamp(
        float(CLOSE_CM).div(max(node.viewZNode.negate(), 1)),
        1,
        CLOSE_GAIN,
      ).sub(1);
      const gain = close.mul(added).add(1);
      far.assign(smoothstep(0, range, signed.abs().add(extra)).mul(gain));
      return float(0);
    })();
    node._CoCMaterial.outputNode = outputStruct(near, far);
    node._CoCMaterial.needsUpdate = true;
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
    // 奥のぼけを重ねる境目は、元の解像度のぼけの量で決める。半分の解像度のまま決めると、
    // 鮮明な枠（出入り口）の縁で、向こうのぼけた絵の切れ目が点線状のぎざぎざになる
    const farAmount = texture(node._CoCRT.textures[1]);
    node._compositeMaterial.fragmentNode = Fn(() => {
      const nearBlur = node._blur16NearTextureNode.sample(uv());
      const farBlur = node._blur16FarTextureNode.sample(uv());
      const base = node.textureNode.sample(uv());
      const blendNear = min(nearBlur.a, 0.5).mul(2);
      const blendFar = min(farAmount.sample(uv()).r, 0.5).mul(2);
      return vec4(
        mix(mix(base.rgb, farBlur.rgb, blendFar), nearBlur.rgb, blendNear),
        1,
      );
    })();
    node._compositeMaterial.needsUpdate = true;
    return result;
  };
  return dofNode;
}
