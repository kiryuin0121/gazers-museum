"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { bloom } from "three/addons/tsl/display/BloomNode.js";
import { dof } from "three/addons/tsl/display/DepthOfFieldNode.js";
import { film } from "three/addons/tsl/display/FilmNode.js";
import { smaa } from "three/addons/tsl/display/SMAANode.js";
import {
  bitAnd,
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
  RenderPipeline,
  Vector2,
  Vector3,
  Vector4,
  type WebGPURenderer,
} from "three/webgpu";
import { averageBokeh } from "@/lib/averageBokeh";
import { tourRuntime } from "@/lib/tour/runtime";
import { compileGate } from "./ReadyProbe";

// 合焦面から離れて最もぼけるまでの距離（cm）と、ぼけの大きさ。歩いている間も弱めない
// （2026-12-30: 歩く間だけ弱めたら、見ようとしていない絵にまでピントが合い、没入感が無いと言われた）
const BLUR_RANGE_CM = 250;
const BLUR_SCALE = 11;
// 見つめている絵の外のぼけ。同じ壁に並ぶ隣の絵は合焦面からの距離が同じなので、距離だけではぼけない。
// 目は見つめている所しか鮮明に見えないので、絵から離れるほど、奥へ離れたのと同じようにぼかす。
// 額縁の角までの距離に対する割合。ここまでは鮮明（その外のぼけの強まり方は lib/tour/walker.ts）
const REGARD_CLEAR = 1.15;
// 何も見つめていない間の、全体のぼけ（合焦面から離れた距離に直した割合）。
// これが無いと、すぐ脇を通る絵が、たまたま焦点の距離に入ってくっきり見える
const IDLE_BLUR = 0.9;
// 何も見つめていない間の、ぼけの大きさの割合。強いままだと、画面のどこも読み取れず、故障に見える
const IDLE_SCALE = 0.75;
// ぼけた所の明るさの上限（リニア）
const BLURRED_PEAK = 0.7;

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
  const blur = useMemo(
    () => ({ range: uniform(BLUR_RANGE_CM), scale: uniform(0) }),
    [],
  );
  // 見つめている絵の、画面の上の中心（左上が原点、0〜1）と、縁までの距離・
  // ぼけが強まる幅（画面の高さに対する割合）、強さ
  const regard = useMemo(
    () => ({
      center: uniform(new Vector2(0.5, 0.5)),
      radius: uniform(1),
      fade: uniform(1),
      aspect: uniform(1),
      // 縦に長い物（出入り口）なら 1。画面ではなく部屋の中の横の距離（cm）で測る
      // （画面で測ると、斜めから見たとき、縮んで見える奥の壁の絵まで鮮明な範囲に入る）
      tall: uniform(0),
      // 画素のカメラの座標から、部屋の横の位置（中心からの cm）を求める行と、画面の半分の大きさ（奥行き 1 あたり）
      across: uniform(new Vector4()),
      half: uniform(new Vector2(1, 1)),
      share: uniform(1),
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
    const onScreen = uv()
      .sub(regard.center)
      .mul(vec2(regard.aspect, 1))
      .length();
    const depth = scenePass.getViewZNode().negate();
    const spot = uv().mul(2).sub(1).mul(vec2(1, -1)).mul(regard.half);
    const inRoom = regard.across
      .dot(vec4(spot.mul(depth), depth.negate(), 1))
      .abs();
    const offAxis = mix(onScreen, inRoom, regard.tall);
    const outside = smoothstep(
      regard.radius,
      regard.radius.add(regard.fade),
      offAxis,
    );
    // 見つめている物の外は、合焦面からの距離に、この分（cm）を足してぼかす
    const beside = mix(float(IDLE_BLUR), outside, regard.share).mul(blur.range);
    const defocus = smoothstep(
      0,
      blur.range,
      scenePass.getViewZNode().negate().sub(focus).abs().add(beside),
    );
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
              tamed,
              scenePass.getViewZNode(),
              focus,
              blur.range as unknown as ReturnType<typeof float>,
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
      smaa(display) as unknown as typeof display,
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
    regard,
  ]);

  useEffect(() => () => pipeline.dispose(), [pipeline]);
  // 優先度 1 で描画を引き受ける（R3F の通常の描画を置き換える）
  const toTarget = useMemo(() => new Vector3(), []);
  const forward = useMemo(() => new Vector3(), []);
  useFrame((_, delta) => {
    if (focusTarget) {
      blur.scale.value = depthOfField * BLUR_SCALE;
      camera.getWorldDirection(forward);
      if (focusTarget === "tour") {
        const { center, radiusCm, fadeCm, tall, share } = tourRuntime.regard;
        const { projectionMatrix } = camera;
        toTarget.copy(center).applyMatrix4(camera.matrixWorldInverse);
        // 後ろにあるときは、画面の外
        const depth = Math.max(1, -toTarget.z);
        // 画面の高さの半分は、奥行き 1 あたりこの長さに当たる
        const half = 1 / projectionMatrix.elements[5];
        toTarget.applyMatrix4(projectionMatrix);
        regard.center.value.set(0.5 + toTarget.x / 2, 0.5 - toTarget.y / 2);
        const heightCm = 2 * half * depth;
        // 縦に長い物は cm のまま、ほかは画面の高さに対する割合で測る
        regard.radius.value = tall
          ? radiusCm
          : (REGARD_CLEAR * radiusCm) / heightCm;
        regard.fade.value = tall ? fadeCm : fadeCm / heightCm;
        regard.aspect.value =
          projectionMatrix.elements[5] / projectionMatrix.elements[0];
        regard.tall.value = tall ? 1 : 0;
        const m = camera.matrixWorld.elements;
        regard.across.value.set(m[0], m[4], m[8], m[12] - center.x);
        regard.half.value.set(1 / projectionMatrix.elements[0], half);
        regard.share.value = share;
        blur.scale.value *= IDLE_SCALE + (1 - IDLE_SCALE) * share;
      }
      if (focusTarget === "tour") toTarget.copy(tourRuntime.focus);
      else toTarget.set(...focusTarget);
      toTarget.sub(camera.position);
      const distance = Math.max(30, toTarget.dot(forward));
      // 目のピント合わせのように、少し遅れて追う
      const k = 1 - Math.exp(-8 * Math.min(delta, 0.1));
      focus.value += (distance - focus.value) * k;
    }
    // 前倒しのコンパイルの間は描かない（読み込み画面の下なので見えない。ReadyProbe）
    if (compileGate.compiling) return;
    pipeline.render();
  }, 1);

  return null;
}
