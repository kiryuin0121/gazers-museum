"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import {
  Color,
  NoColorSpace,
  Object3D,
  PMREMGenerator,
  RepeatWrapping,
  type SpotLight,
  type WebGPURenderer,
} from "three/webgpu";
import { useDecodedTexture } from "@/lib/decodedTexture";
import { createGalleryEnvironmentScene } from "@/lib/galleryEnvironment";
import { FLOOR_Y, ROOM, WALLS, type WallId } from "@/lib/galleryRoom";
import type { GalleryVariant } from "@/lib/galleryVariants";
import { ECHO_WALLS } from "@/lib/nextRoom";
import {
  type MonaLisaFrame,
  type PlacedHanging,
  placeHangings,
} from "@/lib/roomLayout";
import { placeSconces } from "@/lib/sconces";
import { poolWeight, realLightState, tourRuntime } from "@/lib/tour/runtime";
import { setVirtualWeights } from "@/lib/tour/stopLights";
import type { DamaskWallTextures } from "@/shaders/damaskWall";
import { type OakLook, oakFloorNodes } from "@/shaders/oakFloor";
import { setSpotUniforms, spotUniforms } from "@/shaders/virtualLight";
import HungPicture from "./HungPicture";
import { type FrameLip, GalleryEcho, NextRoom } from "./NextRoom";
import {
  Ceiling,
  DEFAULT_FLOOR_LOOK,
  FloorMaterial,
  RoomWall,
  Sill,
  StopBay,
  Trim,
  useFloorTextures,
  WallMounted,
  wallLayout,
} from "./RoomParts";
import Sconces from "./Sconces";

// 展示室（段階 5a）。小さめの長方形の部屋で、4 面の壁に絵が掛かる（lib/galleryRoom.ts）。
// 長さの単位は cm、モナリザの絵の面の中心が原点。
// 本物の光源は、目が動く作品のスポットライト（影を落とす）と、部屋全体に回り込む光だけ。
// ダミーの絵の光、壁の光だまり、ウォールウォッシャーは、受ける材質の中で計算する（shaders/virtualLight.ts）
export default function GalleryRoom({
  variant,
  monaLisa,
  monaLisaLip,
  activeStop,
  floorLook = DEFAULT_FLOOR_LOOK,
}: {
  // モナリザの額縁の内側の縁（奥の敷居の先に見える、展示室の写しの絵に使う）
  monaLisaLip: FrameLip;
  // 床の見た目（比較画像の撮影用に、URL の引数で変えられる）
  floorLook?: OakLook;
  variant: GalleryVariant;
  monaLisa: MonaLisaFrame;
  // 最初に鑑賞する作品の id。見て回る視点が無いとき（批評用の撮影）は、この作品を本物の灯で照らす
  activeStop: string;
}) {
  const gl = useThree((state) => state.gl) as unknown as WebGPURenderer;
  const scene = useThree((state) => state.scene);

  // 映り込み用の環境: 暗い展示室（lib/galleryEnvironment.ts）。額縁の金やニスの光沢に効く
  const { pmrem, environment } = useMemo(() => {
    const pmrem = new PMREMGenerator(gl);
    const environment = pmrem.fromScene(
      createGalleryEnvironmentScene(),
      0.02,
    ).texture;
    return { pmrem, environment };
  }, [gl]);
  useEffect(() => {
    scene.environment = environment;
    return () => {
      scene.environment = null;
      environment.dispose();
      pmrem.dispose();
    };
  }, [scene, environment, pmrem]);
  useEffect(() => {
    scene.environmentIntensity = variant.environment;
  }, [scene, variant.environment]);

  // 壁紙の素材。どれもデータとして扱う（色空間の変換をしない）
  const [tile, wallNormal, paperNormal, paperRoughness] = useDecodedTexture(
    [
      "/textures/wallpaper/damask-tile.webp",
      "/textures/wallpaper/damask-normal.webp",
      "/textures/wallpaper/paper-normal.jpg",
      "/textures/wallpaper/paper-roughness.jpg",
    ],
    (textures) => {
      for (const texture of textures) {
        texture.wrapS = RepeatWrapping;
        texture.wrapT = RepeatWrapping;
        texture.colorSpace = NoColorSpace;
        texture.anisotropy = 8;
      }
    },
  );
  const wallTextures: DamaskWallTextures = useMemo(
    () => ({ tile, normal: wallNormal, paperNormal, paperRoughness }),
    [tile, wallNormal, paperNormal, paperRoughness],
  );

  const placed = useMemo(
    () => placeHangings(variant, monaLisa),
    [variant, monaLisa],
  );
  // 最初に鑑賞する作品の壁。立つ人の視点は部屋の角が画面に入らない範囲なので、
  // 止まっている間に見えるのはこの壁だけ。ほかの壁の絵の画像は展示室が出てから読む（段階 8）
  const activeWall = placed.find((p) => p.hanging.id === activeStop)?.wall.id;
  // 壁付けのブラケット: 絵の掛け方から、空いた隙間に置く
  const sconces = useMemo(() => placeSconces(placed), [placed]);

  // ウォールウォッシャー: 天井際の、壁から 150cm の所に並んだ光。壁の上ほど明るいが、器具の反射板で上下の差は 4 倍以内に抑えられている
  const wash = useMemo(
    () => ({
      topY: ROOM.height / 2 - 10,
      distance: 150,
      eyeY: -EYE_FROM_WALL_CENTER,
      irradiance: variant.wallWash,
      falloff: 0.2,
      spacing: 120,
      color: variant.spot.color,
    }),
    [variant.wallWash, variant.spot.color],
  );

  // 焼き込みの光の値（uniform）。描画のたびに作り直すと材質も作り直されるので、ここでまとめて作る
  const spots = useMemo(
    () => placed.map((p) => spotUniforms(p.spot)),
    [placed],
  );
  const wallLayouts = useMemo(
    () => WALLS.map((wall) => wallLayout(wall, placed, sconces, wash)),
    [placed, wash, sconces],
  );

  return (
    <>
      {/* 部屋全体にわずかに回り込む光（間接光の代わり）。影の中にも紺が残るよう、空側はわずかに青い灰色 */}
      <hemisphereLight args={["#7f8799", "#1d1a16", variant.ambient]} />

      <Sconces sconces={sconces} />
      {WALLS.map((wall, i) => (
        <RoomWall
          key={wall.id}
          wall={wall}
          textures={wallTextures}
          variant={variant}
          layout={wallLayouts[i]}
          doorway={wall.id === "front"}
        />
      ))}

      {placed.map((p, i) =>
        p.hanging.kind === "stop" ? (
          <StopBay
            key={p.hanging.id}
            placed={p}
            variant={variant}
            monaLisa={p.hanging.id === "mona-lisa"}
            deferImage={p.wall.id !== activeWall}
          />
        ) : (
          <WallMounted key={p.hanging.id} placed={p}>
            <HungPicture
              hanging={p.hanging}
              spot={spots[i]}
              deferImage={p.wall.id !== activeWall}
            />
          </WallMounted>
        ),
      )}

      <TourSpotLight
        stops={placed.filter((p) => p.hanging.kind === "stop")}
        fallbackStop={activeStop}
      />
      <Floor placed={placed} look={floorLook} fallbackStop={activeStop} />
      <Ceiling />
      <Trim walls={WALLS} doorways={GALLERY_DOORWAYS} />
      <NextRoom
        textures={wallTextures}
        variant={variant}
        wash={wash}
        monaLisa={monaLisa}
        floorLook={floorLook}
        activeStop={activeStop}
        environment={environment}
      />
      {/* 手前の敷居と奥の敷居。どちらも同じ形で、部屋を回しても位置は変わらない */}
      <Sill wall={WALLS[2]} look={floorLook} />
      <Sill wall={ECHO_WALLS[2]} look={floorLook} />
      <GalleryEcho
        textures={wallTextures}
        variant={variant}
        wash={wash}
        monaLisa={monaLisa}
        monaLisaLip={monaLisaLip}
        floorLook={floorLook}
      />
    </>
  );
}

const GALLERY_DOORWAYS: WallId[] = ["front"];

// 目の高さの、壁の中心からの位置（壁の中心は床から天井の中間）
const EYE_FROM_WALL_CENTER = ROOM.height / 2 + FLOOR_Y;

// 本物のスポットライト（影を落とす 1 灯）。見て回る位置に合わせて、作品の間を移る（段階 5b）。
// 灯を足したり消したりすると、すべての材質のシェーダーが作り直されて止まるので、1 灯の位置と強さだけを変える。
// 歩き出すと前の作品で弱まり、道のりの後半で次の作品で強まる。弱めた分は材質の中の光が補う
function TourSpotLight({
  stops,
  fallbackStop,
}: {
  stops: PlacedHanging[];
  // 見て回る視点が無いとき（批評用の撮影）に照らす作品
  fallbackStop: string;
}) {
  const light = useRef<SpotLight>(null);
  const target = useMemo(() => new Object3D(), []);
  const placedOn = useRef<string | null>(null);
  const color = useMemo(() => new Color(), []);

  useFrame(() => {
    const spot = light.current;
    if (!spot) return;
    const real = tourRuntime.stopIds.length
      ? (() => {
          const state = realLightState();
          return { id: tourRuntime.stopIds[state.stop], weight: state.weight };
        })()
      : {
          id: fallbackStop,
          weight: stops.some((p) => p.hanging.id === fallbackStop) ? 1 : 0,
        };
    const placed = stops.find((p) => p.hanging.id === real.id) ?? stops[0];
    if (placedOn.current !== placed.hanging.id) {
      placedOn.current = placed.hanging.id;
      spot.position.set(...placed.spot.position);
      target.position.set(...placed.spot.target);
      target.updateMatrixWorld();
      spot.angle = placed.spot.angle;
      spot.penumbra = placed.spot.penumbra;
      color.set(placed.spot.color);
      spot.color.copy(color);
      // 部屋の物は動かないので、影は灯が移ったときだけ描き直す
      spot.shadow.needsUpdate = true;
    }
    spot.intensity = placed.spot.intensity * real.weight;
    setVirtualWeights({ id: placed.hanging.id, weight: real.weight });
  });

  return (
    <>
      <primitive object={target} />
      <spotLight
        ref={light}
        target={target}
        decay={2}
        castShadow
        shadow-autoUpdate={false}
        shadow-mapSize={[2048, 2048]}
        // normalBias は額縁と台座の隙間より十分小さくする（大きいと影が物から離れて浮いて見える）
        shadow-bias={-0.00015}
        shadow-normalBias={0.05}
        shadow-radius={5}
        shadow-camera-near={80}
        shadow-camera-far={900}
      />
    </>
  );
}

function Floor({
  placed,
  look,
  fallbackStop,
}: {
  placed: PlacedHanging[];
  look: OakLook;
  fallbackStop: string;
}) {
  const textures = useFloorTextures();
  // 映り込みは、鑑賞中の作品の壁の灯だけ（立つ人は壁を向いていて、頭を回せる範囲では横や背後の壁は床に映らない）。
  // 全部の灯を映り込みの数本ずつで計算すると、床が画面を占めたときに 1 フレーム 27ms かかった。
  // 壁を入れ替えるときにシェーダーを作り直さないよう、灯の数（壁ごとの最大数）の枠を作り、値だけを入れ替える
  const poolSlots = useMemo(() => {
    const counts = WALLS.map(
      (wall) => placed.filter((p) => p.wall.id === wall.id).length,
    );
    return Array.from({ length: Math.max(...counts) }, () =>
      spotUniforms({ ...placed[0].spot, intensity: 0 }),
    );
  }, [placed]);
  const nodes = useMemo(() => {
    const backZ = WALLS[0].center[2];
    return oakFloorNodes(textures, look, {
      spills: placed.map((p) => spotUniforms(p.spill)),
      pools: poolSlots,
      walls: {
        minX: -ROOM.width / 2,
        maxX: ROOM.width / 2,
        minZ: backZ,
        maxZ: backZ + ROOM.depth,
      },
    });
  }, [textures, placed, look, poolSlots]);
  // 見て回る位置に合わせて、映り込ませる壁を選ぶ（作品と作品の中ほどで、弱めてから入れ替える）
  useFrame(() => {
    const id = tourRuntime.stopIds.length
      ? tourRuntime.stopIds[realLightState().stop]
      : fallbackStop;
    const weight = tourRuntime.stopIds.length ? poolWeight() : 1;
    const wall = placed.find((p) => p.hanging.id === id)?.wall.id;
    const onWall = placed.filter((p) => p.wall.id === wall);
    poolSlots.forEach((slot, i) => {
      const spot = onWall[i]?.spot ?? placed[0].spot;
      setSpotUniforms(slot, spot, onWall[i] ? weight : 0);
    });
  });

  return (
    <mesh
      rotation={[-Math.PI / 2, 0, 0]}
      position={[0, FLOOR_Y, WALLS[1].center[2]]}
    >
      <planeGeometry args={[ROOM.width, ROOM.depth]} />
      <FloorMaterial nodes={nodes} />
    </mesh>
  );
}
