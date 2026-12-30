import {
  clamp,
  Fn,
  float,
  If,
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
import type { Node, Texture, TextureNode } from "three/webgpu";

// three.js のピントの深さ（DepthOfFieldNode）の仕上げのぼかしを、周りの画素の平均に替える。
// 元の処理は、赤・緑・青を別々に、周りで一番明るい値を残す。暗い展示室の金の額縁では、
// 1 画素の照り返しが光の粒に広がってきらめき、金の赤と壁の青が合わさって縁が赤紫ににじむ
// これより小さいぼけの半径（画素）は、ぼけていないのと同じ
const STILL_SHARP_PX = 0.25;

// 奥の物のぼけの上限（最もぼけた状態を 1 として）。歩く人は行く先のあちこちへ目を移すので、奥の部屋の絵も何の絵か分かる
const FAR_MOST = 0.35;
// 手前の物のぼけの上限。すぐ脇を通る大きな絵が、何の絵か読める所で止める（強いと、目ではなくレンズに見える）
const NEAR_MOST = 0.5;

type DofInternals = {
  setup(builder: unknown): unknown;
  _CoCBlurNode: { resolutionScale: number };
  _generateKernels(): Record<
    "points16" | "points64",
    Parameters<typeof uniformArray>[0]
  >;
  _CoCTextureNode: TextureNode<"vec4">;
  _blur64TextureNode: TextureNode<"vec4">;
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
  textureNode: TextureNode<"vec4">;
  _CoCRT: { textures: Texture[] };
  _blur16NearTextureNode: { sample(uvNode: Node): Node<"vec4"> };
  _blur16FarTextureNode: { sample(uvNode: Node): Node<"vec4"> };
  _compositeMaterial: { fragmentNode: Node | null; needsUpdate: boolean };
  _blur64Material: { fragmentNode: Node | null; needsUpdate: boolean };
  _blur16Material: { fragmentNode: Node | null; needsUpdate: boolean };
};

// extra は、合焦面からの距離に足す分（cm）。同じ距離にある物も、場所によってぼかせる。
// 元の処理は、合焦面より手前か奥かの片方だけにぼけの量を入れる。足した分があると、絵が合焦面をまたぐ所で
// 手前と奥が切り替わり、鮮明な筋が残る。そこで、奥のぼけは手前の物にも入れ（続いた 1 枚になる）、
// 手前のぼけは、本当に手前にある分だけを重ねる
export function averageBokeh<T>(dofNode: T, extra: Node<"float">): T {
  const node = dofNode as unknown as DofInternals;
  // 手前のぼけの量をならす処理は、半分の解像度で足りる（結果を受け取る描画先が初めから半分）
  node._CoCBlurNode.resolutionScale = 0.5;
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
      // 奥の物のぼけは、離れるほど頭打ちになる（目も同じ）。頭打ちが無いと、出入り口の奥の絵が光の玉になる
      far.assign(
        smoothstep(0, range, signed.abs().add(extra)).mul(
          mix(NEAR_MOST, FAR_MOST, smoothstep(-0.3, 0.3, signed.div(range))),
        ),
      );
      return float(0);
    })();
    node._CoCMaterial.outputNode = outputStruct(near, far);
    node._CoCMaterial.needsUpdate = true;
    const { points16, points64 } = node._generateKernels();
    // 絵の前に立っている間は、画面のほとんどがぼけない。ぼけの半径が画素の数分の 1 の所では、
    // 周りを読まずに抜ける（読んでも同じ色になる。GPU の時間の 3 割がここに使われていた）
    const points = uniformArray(points64);
    node._blur64Material.fragmentNode = Fn(() => {
      const amount = node._CoCTextureNode
        .sample(uv())
        .level(float(0))
        .r.toVar();
      const radius = node.bokehScaleNode.mul(amount);
      const sum = vec3(0).toVar();
      If(radius.lessThan(STILL_SHARP_PX), () => {
        sum.assign(node.textureNode.sample(uv()).level(float(0)).rgb);
      }).Else(() => {
        const step = node._invSize.mul(radius);
        Loop(64, ({ i }) => {
          const offset = step.mul(points.element(i) as unknown as Node<"vec2">);
          sum.addAssign(
            node.textureNode
              .sample(uv().add(offset))
              .level(float(0))
              .rgb.div(64),
          );
        });
      });
      return vec4(sum, amount);
    })();
    node._blur64Material.needsUpdate = true;
    const finer = uniformArray(points16);
    node._blur16Material.fragmentNode = Fn(() => {
      const center = node._blur64TextureNode
        .sample(uv())
        .level(float(0))
        .toVar();
      const radius = node.bokehScaleNode.mul(center.a);
      const sum = vec3(center.rgb).toVar();
      If(radius.greaterThanEqual(STILL_SHARP_PX), () => {
        const step = node._invSize.mul(radius);
        Loop(16, ({ i }) => {
          const offset = step.mul(finer.element(i) as unknown as Node<"vec2">);
          sum.addAssign(
            node._blur64TextureNode.sample(uv().add(offset)).level(float(0))
              .rgb,
          );
        });
        sum.divAssign(17);
      });
      return vec4(sum, center.a);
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
