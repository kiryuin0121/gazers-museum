"use client";

import { useFrame, useThree } from "@react-three/fiber";
import {
  Component,
  type ComponentProps,
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { texture, uniform } from "three/tsl";
import {
  DoubleSide,
  type Group,
  MeshStandardNodeMaterial,
  type Object3D,
  SRGBColorSpace,
  Texture,
  type TextureNode,
  type WebGPURenderer,
} from "three/webgpu";
import { useDecodedTexture } from "@/lib/decodedTexture";
import type { Hanging } from "@/lib/galleryRoom";
import {
  buildFrameGeometry,
  FRAME_OVERLAP_CM,
  frameOuterSize,
  MOULDINGS,
  mouldingRebateZ,
} from "@/lib/moulding";
import type { Painting as PaintingData } from "@/lib/paintings";
import { type FixedGaze, readParams } from "@/lib/params";
import type { RailFrameMeta } from "@/lib/railFrames";
import { tourRuntime } from "@/lib/tour/runtime";
import { hungCanvasNodes, hungFrameNodes } from "@/shaders/hungPicture";
import type { SpotUniforms } from "@/shaders/virtualLight";
import { eyesLoadAfter, useExhibitStore } from "@/stores/exhibit";
import Painting, { prepareColorTexture, StillPainting } from "./Painting";
import RailFrame from "./RailFrame";

// 下描きの絵から、仕上がった絵へ移る時間（秒）
const REVEAL_SECONDS = 10;

// 下描きの絵（表面の素材つき）と、色が入る順番、下地の見える範囲の画像。
// slow: 絵の前に立っているときに、ゆっくり見せる。そうでなければすぐに移す
type Reveal = {
  slow: boolean;
  painting: ComponentProps<typeof StillPainting>["painting"];
  order: string;
  bare: string;
};

// 展示室に掛けた、目の動かない絵（ダミーと、目が動く前の作品の枠）。額縁は断面を一周させた軽い形。
// 置く位置は親（壁の座標系、額縁の裏が z = 0）で決める。光は焼き込みのスポットライトから受ける
export default function HungPicture({
  hanging,
  spot,
  castShadow = false,
  rail = null,
  deferImage = false,
  eyePainting = null,
  reveal = null,
  onBroken,
}: {
  // 下描きの絵から、目が動く絵へ仕上がっていく枠（来館者の肖像）
  reveal?: Reveal | null;
  // 目が動く絵を読めなかったときに呼ぶ（来館者に知らせる）
  onBroken?: () => void;
  // 目が動く絵（段階 9）。展示室が出てから目元の層を読み、届くまでは止まった画像を見せる
  eyePainting?: PaintingData | null;
  hanging: Hanging;
  spot: SpotUniforms;
  castShadow?: boolean;
  // 彫刻の額縁（目が動く作品の枠）。あれば断面の額縁の代わりに使う
  rail?: RailFrameMeta | null;
  // 絵の画像を展示室が出てから読む（初めの位置から見えない絵。段階 8）
  deferImage?: boolean;
}) {
  if (!hanging.image || !hanging.frame) {
    throw new Error(`${hanging.id} は画像と額縁がありません`);
  }
  const style = MOULDINGS[hanging.frame];
  // 絵が額縁の見える縁の下に入り込む幅
  const overlap = rail
    ? (hanging.sizeCm.width - rail.sightCm.width) / 2
    : FRAME_OVERLAP_CM;
  const image = hanging.image;
  // 目が動く絵に入れ替わったら、止まった画像の板は描かない
  const [shownId, setShownId] = useState<string | null>(null);
  const eyeReady = eyePainting !== null && shownId === eyePainting.id;
  const [coveredId, setCoveredId] = useState<string | null>(null);
  const dissolves = reveal !== null;
  // 下描きの絵を、仕上がりと同じ表面の材質で出せたか
  const [underShown, setUnderShown] = useState(false);
  // 下描きの素材を読めなかった（仕上がるところは見せずに、出来た絵をそのまま出す）
  const [underFailed, setUnderFailed] = useState(false);
  // 仕上がった絵が、下描きの下から出終わったか
  const revealed = eyeReady && (underFailed || coveredId === eyePainting.id);
  // 確認の撮影が、来館者の絵が出るまで待つための目印（tools/review/portrait_flow.py）
  useEffect(() => {
    if (dissolves)
      document.documentElement.toggleAttribute("data-visitor-shown", revealed);
  }, [dissolves, revealed]);
  const stillShown = reveal ? !underShown && !revealed : !eyeReady;
  // 額縁の内側の縁（同じ物を渡し続ける。変わると絵の材質が作り直され、コンパイルし直しになる）
  const frameLip = useMemo(
    () => (rail ? { sightCm: rail.sightCm, heightCm: rail.lipHeightCm } : null),
    [rail],
  );
  // 材質は仮の画像で作り、届いた画像に差し替える。差し替えではシェーダーが作り直されないので、
  // 後から読む絵も、読み込み画面の裏のコンパイルに含まれる
  const placeholder = useMemo(() => placeholderImage(), []);

  const geometry = useMemo(
    () => buildFrameGeometry(frameOuterSize(hanging.sizeCm, style), style),
    [hanging.sizeCm, style],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);

  const materials = useMemo(() => {
    const frameNodes = hungFrameNodes(style, spot);
    const frame = new MeshStandardNodeMaterial({ side: DoubleSide });
    frame.colorNode = frameNodes.colorNode;
    frame.metalnessNode = frameNodes.metalnessNode;
    frame.roughnessNode = frameNodes.roughnessNode;
    if (frameNodes.normalNode) frame.normalNode = frameNodes.normalNode;
    if (frameNodes.aoNode) frame.aoNode = frameNodes.aoNode;
    frame.emissiveNode = frameNodes.emissiveNode;

    const canvasNodes = hungCanvasNodes(
      placeholder,
      hanging.sizeCm,
      overlap,
      spot,
    );
    const canvas = new MeshStandardNodeMaterial();
    canvas.colorNode = canvasNodes.colorNode;
    canvas.roughnessNode = canvasNodes.roughnessNode;
    canvas.emissiveNode = canvasNodes.emissiveNode;
    return { frame, canvas, mapNode: canvasNodes.mapNode };
  }, [style, spot, placeholder, hanging.sizeCm, overlap]);
  useEffect(() => () => placeholder.dispose(), [placeholder]);
  const setMap = (map: Texture) => {
    materials.mapNode.value = map;
  };
  const loader = (
    <ImageLoader url={image} node={materials.mapNode} onLoad={setMap} />
  );
  // 初めの位置から見える絵は、展示室が出る前に読む（読み込みの待ちに含める）
  const imageLoader = deferImage ? <AfterReady>{loader}</AfterReady> : loader;
  useEffect(
    () => () => {
      materials.frame.dispose();
      materials.canvas.dispose();
    },
    [materials],
  );

  // 絵は額縁の見える縁の少し奥（額縁の裏から、断面の最後の点の高さ）
  const canvasZ = mouldingRebateZ(style) - 0.15;

  if (rail) {
    // 彫刻の額縁の座標は絵の面が z = 0。額縁の裏が親の原点に来るようにずらす
    return (
      <group position={[0, 0, -rail.backZ]}>
        {imageLoader}
        <AfterReady>
          {/* 形の送信とコンパイルを、歩いて初めて見えた瞬間ではなく、読み終えたときに済ませる */}
          <CompiledGroup>
            <RailFrame meta={rail} spot={spot} />
          </CompiledGroup>
        </AfterReady>
        {eyePainting && (
          // 絵が替わったら、前の絵の失敗を引き継がない
          <AfterReady key={eyePainting.id}>
            <EyePaintingSlot
              painting={eyePainting}
              spot={spot}
              frameLip={frameLip as NonNullable<typeof frameLip>}
              stopId={hanging.id}
              onShown={() => setShownId(eyePainting.id)}
              onBroken={onBroken}
            />
          </AfterReady>
        )}
        {reveal && !revealed && !underFailed && (
          <AfterReady onFail={() => setUnderFailed(true)}>
            <UnderPaintingSlot
              reveal={reveal}
              spot={spot}
              frameLip={frameLip as NonNullable<typeof frameLip>}
              stopId={hanging.id}
              start={eyeReady}
              finished={eyePainting?.base.file ?? null}
              onShown={setUnderShown}
              onDone={() => setCoveredId(eyePainting?.id ?? null)}
            />
          </AfterReady>
        )}
        <mesh
          material={materials.canvas}
          receiveShadow={castShadow}
          visible={stillShown}
          // 来館者の絵が下描きの素材より先に届いたら、下描きが出るまで手前で隠しておく
          position={[0, 0, reveal ? 0.05 : 0]}
        >
          <planeGeometry args={[hanging.sizeCm.width, hanging.sizeCm.height]} />
        </mesh>
      </group>
    );
  }

  return (
    <group>
      {imageLoader}
      <mesh
        geometry={geometry}
        material={materials.frame}
        castShadow={castShadow}
        receiveShadow={castShadow}
      />
      <mesh
        position={[0, 0, canvasZ]}
        material={materials.canvas}
        receiveShadow={castShadow}
      >
        <planeGeometry args={[hanging.sizeCm.width, hanging.sizeCm.height]} />
      </mesh>
    </group>
  );
}

// 展示室が出てから読む物（段階 8）。鑑賞中でない作品の彫刻の額縁（形の glb が 1 つ約 1.2MB）と、
// 初めの位置から見えない絵の画像。歩いて着くまでに読み終わる。彫刻の額縁の質感の画像はモナリザの額縁と共通
export function AfterReady({
  children,
  onFail,
}: {
  children: ReactNode;
  onFail?: () => void;
}) {
  const ready = useExhibitStore((state) => state.ready);
  if (!ready) return null;
  return (
    <LoadBoundary onFail={onFail}>
      <Suspense fallback={null}>{children}</Suspense>
    </LoadBoundary>
  );
}

// 後から読む素材が（やり直しても）読めなかったとき、その物だけを出さずに鑑賞を続ける（2026-12-29）。
// ここで受けないと、絵 1 枚の失敗で画面の全体がエラーの表示に変わる
class LoadBoundary extends Component<
  { children: ReactNode; onFail?: () => void },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("後から読む素材を出せませんでした", error);
    this.props.onFail?.();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

// 鑑賞を始める作品（モナリザ。Scene が置く）の絵（2026-12-11）。展示室はまず目の動かない同じ見た目の絵で出し、
// 目元の層といちばん重い目元のシェーダーは、展示室が出てから裏で読んでコンパイルし、終わったら入れ替える。
// 最初に読む量が約 3.9MB 減り、コンパイルの待ちも短くなる。操作方法を選ぶモーダルの間に入れ替えが終わる見込み。
// 見た目の確認用に視線・まぶたを固定したとき（?gaze= ?lid=）は、撮影が入れ替わりを待たないように最初から目が動く絵
export function DeferredEyePainting({
  painting,
  spot,
  frameLip,
  stopId,
  eager,
  fixedLid,
  fixedGaze,
}: {
  painting: PaintingData;
  spot: SpotUniforms | null;
  frameLip: EyePaintingSlotProps["frameLip"] | null;
  stopId: string;
  eager: boolean;
  fixedLid: number | null;
  fixedGaze: FixedGaze | null;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (eager) useExhibitStore.getState().markEyesShown(painting.id);
  }, [eager, painting.id]);
  if (eager)
    return (
      <Painting
        painting={painting}
        fixedLid={fixedLid}
        fixedGaze={fixedGaze}
        spot={spot}
        stopId={stopId}
        frameLip={frameLip}
      />
    );
  return (
    <>
      <StillPainting
        painting={painting}
        spot={spot}
        frameLip={frameLip}
        visible={!shown}
      />
      {frameLip && (
        <AfterReady>
          <EyePaintingSlot
            painting={painting}
            spot={spot}
            frameLip={frameLip}
            stopId={stopId}
            onShown={() => setShown(true)}
          />
        </AfterReady>
      )}
    </>
  );
}

// 後から読んだ物を、通常の描画に映さないまま置いておくレイヤー
const HIDDEN_LAYER = 7;

// 目が動く絵（段階 9）。目元の層は展示室が出てから読む（AfterReady の中に置く）。
// 届いたら、通常の描画に映らないレイヤーのまま裏でシェーダーをコンパイルし、終わってから止まった画像と入れ替える。
// そのまま出すと、初めて画面に入った瞬間に、いちばん重い目元のシェーダーのコンパイルで止まる
// 読み込みとコンパイルは作品ごとに 1 枚ずつ（EYE_LOAD_ORDER の前の作品が入れ替わってから）。
// 展示室が出た直後に全部を一度に走らせると、入場直後が 1 秒 10 フレームほどになっていた
export function EyePaintingSlot(props: EyePaintingSlotProps) {
  const after = eyesLoadAfter(props.painting.id);
  const waiting = useExhibitStore(
    (state) => after !== null && !state.eyesShown.includes(after),
  );
  if (waiting) return null;
  return (
    // 失敗したら止まった画像のまま、次の作品の読み込みへ進む
    <LoadBoundary
      onFail={() => {
        useExhibitStore.getState().markEyesShown(props.painting.id);
        props.onBroken?.();
      }}
    >
      <Suspense fallback={null}>
        <EyePaintingLoader {...props} />
      </Suspense>
    </LoadBoundary>
  );
}

type EyePaintingSlotProps = {
  painting: PaintingData;
  spot: SpotUniforms | null;
  frameLip: { sightCm: { width: number; height: number }; heightCm: number };
  stopId: string;
  onShown: () => void;
  onBroken?: () => void;
};

function EyePaintingLoader({
  painting,
  spot,
  frameLip,
  stopId,
  onShown,
}: EyePaintingSlotProps) {
  const params = useMemo(() => readParams(), []);
  return (
    <CompiledGroup
      onShown={() => {
        onShown();
        useExhibitStore.getState().markEyesShown(painting.id);
      }}
    >
      <Painting
        painting={painting}
        spot={spot}
        stopId={stopId}
        fixedLid={params.lid}
        fixedGaze={params.gaze}
        frameLip={frameLip}
      />
    </CompiledGroup>
  );
}

type UnderPaintingProps = Omit<
  EyePaintingSlotProps,
  "painting" | "onShown" | "onBroken"
> & {
  reveal: Reveal;
  start: boolean;
  // 仕上がった絵の画像（下塗りの明暗に使う）
  finished: string | null;
  onShown: (shown: boolean) => void;
  onDone: () => void;
};

// 既存の絵の目が入れ替わってから読む（展示室が出た直後に、コンパイルを重ねない）
function UnderPaintingSlot(props: UnderPaintingProps) {
  const after = eyesLoadAfter(props.stopId);
  const waiting = useExhibitStore(
    (state) => after !== null && !state.eyesShown.includes(after),
  );
  return waiting ? null : <UnderPainting {...props} />;
}

// 下描きの絵。仕上がった絵のすぐ手前に重ね、用意ができたら（start）下塗りをしてから色を入れる
function UnderPainting({
  reveal,
  spot,
  frameLip,
  stopId,
  start,
  finished,
  onShown,
  onDone,
}: UnderPaintingProps) {
  const dissolve = useMemo(
    () => ({
      order: reveal.order,
      bare: reveal.bare,
      amount: uniform(0),
      finished: texture(placeholderImage()),
    }),
    [reveal.order, reveal.bare],
  );
  const placeholder = useRef(dissolve.finished.value);
  const progress = useRef(0);
  useEffect(() => () => onShown(false), [onShown]);
  useEffect(() => {
    tourRuntime.revealing = stopId;
    return () => {
      tourRuntime.revealing = null;
    };
  }, [stopId]);
  useFrame((_, delta) => {
    if (!start) {
      // 別の絵に替わったら、また下描きから始める
      progress.current = 0;
      dissolve.amount.value = 0;
      return;
    }
    if (progress.current >= 1) return;
    if (reveal.slow) {
      // 絵の前に立ち止まるまで待つ
      const { walking, approaching, stopIds } = tourRuntime;
      if (walking || stopIds[approaching] !== stopId) return;
      progress.current += Math.min(delta, 0.1) / REVEAL_SECONDS;
    } else progress.current = 1;
    dissolve.amount.value = Math.min(1, progress.current);
    if (progress.current >= 1) onDone();
  });
  return (
    <CompiledGroup onShown={() => onShown(true)}>
      {finished && (
        // 読めないときの知らせは、目が動く絵の側から出る
        <LoadBoundary key={finished}>
          <Suspense fallback={null}>
            <FinishedImage
              url={finished}
              node={dissolve.finished}
              placeholder={placeholder.current}
            />
          </Suspense>
        </LoadBoundary>
      )}
      <StillPainting
        painting={reveal.painting}
        spot={spot}
        frameLip={frameLip}
        dissolve={dissolve}
      />
    </CompiledGroup>
  );
}

// 仕上がった絵の画像を、下描きの材質に渡す（描く物は無い。Painting と同じ設定で読み、同じテクスチャを使う）
function FinishedImage({
  url,
  node,
  placeholder,
}: {
  url: string;
  node: TextureNode;
  placeholder: Texture;
}) {
  const map = useDecodedTexture(url, prepareColorTexture);
  useLayoutEffect(() => {
    node.value = map;
    // 途中で絵を外したら仮の画像に戻す（手放した画像を指したままだと、中身の無い同じ大きさのテクスチャが作り直される）
    return () => {
      node.value = placeholder;
    };
  }, [map, node, placeholder]);
  return null;
}

// 裏のコンパイルは必ず 1 つずつ行う。compileAsync は途中で描画に譲る間、renderer の状態を 1 か所に控えるので、
// 2 つ重なると控えが上書きされ、その後の描画が画面に出なくなる（2026-12-29 に来館者の枠で確認）
let compiling: Promise<unknown> = Promise.resolve();

// 後から読んだ物を、通常の描画に映らないレイヤーのまま裏でコンパイルし、終わってから出す
function CompiledGroup({
  children,
  onShown,
}: {
  children: ReactNode;
  onShown?: () => void;
}) {
  const group = useRef<Group>(null);
  const gl = useThree((state) => state.gl) as unknown as WebGPURenderer;
  const scene = useThree((state) => state.scene);
  const camera = useThree((state) => state.camera);
  const onShownRef = useRef(onShown);
  onShownRef.current = onShown;

  // 描画の前に隠す（useEffect だと、隠す前の 1 フレームで描かれて同期のコンパイルが起きる）
  useLayoutEffect(() => {
    const root = group.current;
    if (!root) return;
    const objects: Object3D[] = [];
    root.traverse((object) => {
      objects.push(object);
      object.layers.set(HIDDEN_LAYER);
    });
    const culled = objects.filter((object) => object.frustumCulled);
    for (const object of culled) object.frustumCulled = false;
    // 全部のレイヤーを見る複製のカメラでコンパイルする（GPU のパイプラインはシェーダーの中身で共有される）
    const compileCamera = camera.clone();
    compileCamera.layers.enableAll();
    let cancelled = false;
    compiling = compiling
      .then(() =>
        cancelled ? undefined : gl.compileAsync(root, compileCamera, scene),
      )
      .catch(() => {
        // 前倒しに失敗しても、描画のときにコンパイルされる
      })
      .finally(() => {
        if (cancelled) return;
        for (const object of culled) object.frustumCulled = true;
        for (const object of objects) object.layers.set(0);
        onShownRef.current?.();
      });
    return () => {
      cancelled = true;
    };
  }, [gl, scene, camera]);

  return <group ref={group}>{children}</group>;
}

// 読んだときに 1 回だけ設定する（目が動く絵と同じ画像を使う枠では、後から目が動く絵の設定に変わる）
function prepareStillTexture(texture: Texture) {
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
}

// 絵の画像を読み、材質のテクスチャを差し替える（描く物は無い）
function ImageLoader({
  url,
  node,
  onLoad,
}: {
  url: string;
  node: { value: Texture };
  onLoad: (map: Texture) => void;
}) {
  const map = useDecodedTexture(url, prepareStillTexture);
  useEffect(() => {
    if (node.value !== map) onLoad(map);
  }, [map, node, onLoad]);
  return null;
}

// 届くまでの仮の画像: 暗い 1 画素（読み込んだ画像と同じ設定にして、シェーダーを同じにする）
function placeholderImage() {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d");
  if (context) {
    context.fillStyle = "#1a1612";
    context.fillRect(0, 0, 1, 1);
  }
  const texture = new Texture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}
