"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { dof } from "three/addons/tsl/display/DepthOfFieldNode.js";
import { film } from "three/addons/tsl/display/FilmNode.js";
import { smaa } from "three/addons/tsl/display/SMAANode.js";
import {
  bitAnd,
  convertToTexture,
  Fn,
  float,
  floatBitsToUint,
  max,
  min,
  mix,
  pass,
  renderOutput,
  select,
  smoothstep,
  uint,
  uniform,
  uv,
  vec2,
  vec4,
} from "three/tsl";
import {
  HalfFloatType,
  RenderPipeline,
  type RenderTarget,
  UnsignedByteType,
  Vector2,
  Vector3,
  type WebGPURenderer,
} from "three/webgpu";
import { averageBokeh } from "@/lib/averageBokeh";
import {
  AROUND_MOST,
  AROUND_REACH,
  blurRange,
  FOCUS_RATE,
  rangeBehind,
} from "@/lib/tour/gaze";
import { tourRuntime } from "@/lib/tour/runtime";
import { compileGate } from "./ReadyProbe";

// ぼけの大きさ。合焦面から離れて最もぼけるまでの距離は lib/tour/gaze.ts の blurRange
const BLUR_SCALE = 11;
// 上の値を決めたときの、描画先の高さ（画素）。ぼけは画面の高さに対して同じ大きさにする
// （画素数のままだと、歩く間に解像度を下げたとき（AdaptiveResolution）にぼけが強まり、画面の細かいスマホでは弱まる）
const BLUR_HEIGHT_PX = 1200;
// ぼけた所の明るさの上限（リニア）
const BLURRED_PEAK = 0.7;

// 途中の結果を受ける描画先に、使わない深度を付けない
const NO_DEPTH = { type: HalfFloatType, depthBuffer: false };

// SMAA の途中の 2 枚（縁と重み）は 0〜1 の値なので、1 色 8 ビットで足りる
function lighterSmaa<T>(node: T): T {
  const { _renderTargetEdges, _renderTargetWeights } =
    node as unknown as Record<
      "_renderTargetEdges" | "_renderTargetWeights",
      RenderTarget
    >;
  _renderTargetEdges.texture.type = UnsignedByteType;
  _renderTargetWeights.texture.type = UnsignedByteType;
  return node;
}

// 写真らしさの後処理。どれも「気づかれない強さ」に留める（強くすると加工した CG に見える）
// - ブルーム: しきい値を高くし、金の稜線やニスの最も明るい光だけをにじませる
// - 周辺減光: レンズの性質。画面の端をわずかに暗くする
// - 粒状ノイズ: 暗部の色の段差（バンディング）を消すディザも兼ねる。トーンマッピングの後にかける
// - ピントの深さ: 鑑賞している絵に合焦し、手前と奥の物をぼかす（人が絵を見つめているときの見え方。
//   引きの画面で、注目していない物まで鮮明だと没入感が損なわれる）
// 縁のギザギザ: SMAA（下の説明）
export default function Effects({
  bloomStrength = 0.05,
  vignette = 0.08,
  grain = 0.05,
  focusTarget = null,
  depthOfField = 1,
}: {
  bloomStrength?: number;
  vignette?: number;
  grain?: number;
  // 合焦する点（部屋の座標、cm）。"tour" は見て回る視点が決める点（鑑賞中の絵の中心、歩いている間は見ている点）
  focusTarget?: [number, number, number] | "tour" | null;
  // ピントの深さの強さ（0 で無し、1 が標準）
  depthOfField?: number;
}) {
  const gl = useThree((state) => state.gl) as unknown as WebGPURenderer;
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);

  // 合焦する距離（カメラの向きに沿った距離、cm）。毎フレーム、絵までの距離に追従させる
  const focus = useMemo(() => uniform(200), []);
  // ぼけ方: 合焦面から離れて最もぼけるまでの距離（cm）と、ぼけの大きさ
  // （手前と奥で別に持つ）
  const blur = useMemo(
    () => ({
      range: uniform(250),
      behind: uniform(250),
      scale: uniform(0),
    }),
    [],
  );
  // 視線の当たる所: 画面の上の位置（左上が原点、0〜1）と、鮮明な広さ（画面の高さに対する割合）、強さ
  const around = useMemo(
    () => ({
      center: uniform(new Vector2(0.5, 0.5)),
      clear: uniform(1),
      aspect: uniform(1),
      strength: uniform(0),
    }),
    [],
  );

  const pipeline = useMemo(() => {
    const p = new RenderPipeline(gl);
    // 縁のギザギザは MSAA ではなく、最後に SMAA で消す（2026-12-10）。
    // 彫刻の額縁は細かい三角形の集まりで、MSAA 4× だと寄った位置で 1 フレームが 60fps に収まらなかった。
    // SMAA は額縁の縁を MSAA 4× に近いなめらかさにし、絵の質感（ひび・粒）は変えない（比較画像で確認）
    const scenePass = pass(scene, camera, { samples: 0 });
    const rawColor = scenePass.getTextureNode("output");
    // 数でない値（NaN）・無限大の画素は 0 にする。1 画素でも残ると、ブルームとピントの深さの処理が
    // 画面の広い範囲に広げ、黒い四角のちらつきになる（2026-12-09 のユーザーの指摘）。
    // 浅い角度で見た壁紙に、数フレームに 1 画素ほど出る（法線マップの接線の組み立てが退化する所と見ている）。
    // 守りの無い状態で 150 フレーム中 4 回、守りを入れて 0 回。?nan で該当の画素を赤紫に塗って探せる
    const bad = Fn(() => {
      const sum = rawColor.r.add(rawColor.g).add(rawColor.b).add(rawColor.a);
      // 型の定義では BitcastNode が uint のノードとして扱えない
      const bits = floatBitsToUint(sum) as unknown as ReturnType<typeof uint>;
      return bitAnd(bits, uint(0x7f800000)).equal(uint(0x7f800000));
    })();
    const DEBUG_NAN =
      typeof window !== "undefined" && window.location.search.includes("nan");
    const color = select(
      bad,
      DEBUG_NAN ? vec4(1, 0, 1, 1) : vec4(0, 0, 0, 1),
      rawColor,
    ) as unknown as typeof rawColor;
    // ぼかしの処理は、周りの画素の最大値を残す。金の額縁の 1 画素だけの照り返しが光の粒に広がって
    // きらめくので、ぼける所ほど、明るさの上限を下げてから渡す（合焦した所は変えない）
    const offGaze = uv()
      .sub(around.center)
      .mul(vec2(around.aspect, 1))
      .length();
    const signed = scenePass.getViewZNode().negate().sub(focus);
    const range = select(signed.greaterThan(0), blur.behind, blur.range);
    // 視線から離れた所は、合焦面からの距離に、この分（cm）を足してぼかす
    const beside = smoothstep(
      around.clear,
      around.clear.mul(AROUND_REACH),
      offGaze,
    )
      .mul(around.strength)
      .mul(AROUND_MOST)
      .mul(range);
    const defocus = smoothstep(0, range, signed.abs().add(beside));
    const peak = max(max(color.r, color.g), color.b);
    const limit = mix(float(8), float(BLURRED_PEAK), defocus.mul(4).min(1));
    const tamed = vec4(
      color.rgb.mul(min(float(1), limit.div(max(peak, 1e-4)))),
      color.a,
    ) as unknown as typeof color;
    // 合焦面から 2.5m 離れると最もぼける（作り直しの批評 round 1: 3.5m では壁沿いの奥のぼけが弱かった）。
    // ぼけの大きさは強さで変える
    const hdr =
      depthOfField > 0 && focusTarget
        ? (averageBokeh(
            dof(
              convertToTexture(
                tamed,
                null,
                null,
                NO_DEPTH,
              ) as unknown as typeof tamed,
              scenePass.getViewZNode(),
              focus,
              range as unknown as ReturnType<typeof float>,
              // 標準（1）の強さは、ユーザーが比較画像の弱と強の中間を選んだもの
              blur.scale as unknown as ReturnType<typeof float>,
              // 型の定義では vec4 のノードとして扱えないが、描画の結果の色（vec4）を返す
            ),
            beside,
          ) as unknown as typeof color)
        : color;

    const glow = bloom(hdr, bloomStrength, 0.35, 0.9);
    const edge = uv().sub(0.5).length().mul(1.4);
    const vignetted = hdr
      .add(glow)
      .mul(mix(float(1), float(1 - vignette), smoothstep(0.35, 1.0, edge)));

    // トーンマッピングと色空間の変換を先に済ませ、表示用の色に粒を乗せる
    p.outputColorTransform = false;
    // 粒は縁の検出を乱すので、SMAA の後に乗せる
    const display = renderOutput(vignetted);
    p.outputNode = film(
      lighterSmaa(
        smaa(convertToTexture(display, null, null, NO_DEPTH)),
      ) as unknown as typeof display,
      float(grain),
    );
    return p;
  }, [
    gl,
    scene,
    camera,
    bloomStrength,
    vignette,
    grain,
    depthOfField,
    focusTarget,
    focus,
    blur,
    around,
  ]);

  useEffect(() => () => pipeline.dispose(), [pipeline]);
  // 優先度 1 で描画を引き受ける（R3F の通常の描画を置き換える）
  const buffer = useMemo(() => new Vector2(), []);
  const toTarget = useMemo(() => new Vector3(), []);
  const forward = useMemo(() => new Vector3(), []);
  useFrame((_, delta) => {
    if (focusTarget) {
      gl.getDrawingBufferSize(buffer);
      blur.scale.value =
        depthOfField * BLUR_SCALE * (buffer.y / BLUR_HEIGHT_PX);
      camera.getWorldDirection(forward);
      if (focusTarget === "tour") {
        toTarget
          .copy(tourRuntime.focus)
          .applyMatrix4(camera.matrixWorldInverse);
        const depth = Math.max(30, -toTarget.z);
        const { elements } = camera.projectionMatrix;
        toTarget.applyMatrix4(camera.projectionMatrix);
        around.center.value.set(0.5 + toTarget.x / 2, 0.5 - toTarget.y / 2);
        around.clear.value =
          (tourRuntime.around.clearCm * elements[5]) / (2 * depth);
        around.aspect.value = elements[5] / elements[0];
        around.strength.value = tourRuntime.around.strength;
        toTarget.copy(tourRuntime.focus);
      } else toTarget.set(...focusTarget);
      toTarget.sub(camera.position);
      const distance = Math.max(30, toTarget.dot(forward));
      // 目のピント合わせのように、少し遅れて追う
      const k = 1 - Math.exp(-FOCUS_RATE * Math.min(delta, 0.1));
      focus.value += (distance - focus.value) * k;
      const range = blurRange(
        focus.value,
        (focusTarget === "tour" && tourRuntime.sharp) || [distance, distance],
      );
      // 広げるのはすぐに、狭めるのはゆっくり（狭め方が速いと、周りが急にぼけて見える）
      blur.range.value +=
        (range - blur.range.value) *
        (range > blur.range.value
          ? 1
          : 1 - Math.exp(-3 * Math.min(delta, 0.1)));
      blur.behind.value =
        focusTarget === "tour"
          ? rangeBehind(blur.range.value, focus.value, tourRuntime.backdrop)
          : blur.range.value;
    }
    // 前倒しのコンパイルの間は描かない（読み込み画面の下なので見えない。ReadyProbe）
    if (compileGate.compiling) return;
    pipeline.render();
  }, 1);

  return null;
}
