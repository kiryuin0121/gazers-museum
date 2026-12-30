"use client";

import { useFrame } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { uniform } from "three/tsl";
import type {
  Group,
  Mesh,
  MeshStandardNodeMaterial,
  Texture,
} from "three/webgpu";
import {
  FLOOR_Y,
  ROOM,
  VISITOR_FRAME_ID,
  type WallId,
} from "@/lib/galleryRoom";
import type { GalleryVariant } from "@/lib/galleryVariants";
import {
  ECHO_HANGINGS,
  ECHO_WALLS,
  NEXT_ROOM,
  NEXT_ROOM_HANGINGS,
  NEXT_ROOM_WALLS,
  TURN_CENTER_Z,
} from "@/lib/nextRoom";
import { findPainting } from "@/lib/paintings";
import { costumeFiles, costumes } from "@/lib/portrait/costume";
import { findRailFrame } from "@/lib/railFrames";
import { RoomEnvironment } from "@/lib/roomEnvironment";
import { type MonaLisaFrame, placeHangings } from "@/lib/roomLayout";
import { placeSconces } from "@/lib/sconces";
import { tourRuntime } from "@/lib/tour/runtime";
import type {
  DamaskWallLayout,
  DamaskWallTextures,
} from "@/shaders/damaskWall";
import {
  type OakLook,
  oakFloorNodes,
  type WallPools,
} from "@/shaders/oakFloor";
import { spotUniforms, turnSpotUniforms } from "@/shaders/virtualLight";
import { usePortraitStore } from "@/stores/portrait";
import HungPicture, { AfterReady } from "./HungPicture";
import { StillPainting } from "./Painting";
import RailFrame from "./RailFrame";
import {
  Ceiling,
  FloorMaterial,
  RoomWall,
  StopBay,
  Trim,
  useFloorTextures,
  WallMounted,
  wallLayout,
} from "./RoomParts";
import Sconces from "./Sconces";

export type FrameLip = Parameters<typeof StillPainting>[0]["frameLip"];

type RoomProps = {
  floorLook: OakLook;
  textures: DamaskWallTextures;
  variant: GalleryVariant;
  wash: DamaskWallLayout["wash"];
  monaLisa: MonaLisaFrame;
};

// 隣の展示室の光の強さ（展示室を 1 として）。スポットライトと、壁をなでる光・床
const NEXT_ROOM_LIGHT = { spot: 1, wash: 0.85, floor: 0.9 };
const NEXT_ROOM_DOORWAYS: WallId[] = ["front", "back"];
const ECHO_BACK_WALL = ECHO_WALLS[0];
const ECHO_BACK_WALLS = [ECHO_BACK_WALL];
const NO_DOORWAYS: WallId[] = [];

// 隣の展示室（lib/nextRoom.ts）。前後の敷居で展示室とつながる。
// どちらの敷居も画面に入らないときに、部屋ごと 180° 回して、奥の敷居を展示室の入口に重ねる（tourRuntime.roomTurned）。
// 物は親の group で回し、材質の中で部屋の座標を使う光と床の板の模様は、uniform の値を回す（材質は作り直さない）
export function NextRoom({
  textures,
  variant,
  wash,
  monaLisa,
  floorLook,
  activeStop,
  environment,
}: RoomProps & { activeStop: string; environment: Texture }) {
  const room = useRef<Group>(null);
  // 来館者の肖像（出来るまでは null で、頭部が下描きの絵を見せる）
  const visitor = usePortraitStore((state) => state.hung);
  const giveUp = usePortraitStore((state) => state.giveUp);
  const reveal = useMemo(() => {
    const costume =
      costumes.find(({ id }) => id === visitor?.costumeId) ?? costumes[0];
    const files = costumeFiles(costume.id);
    const { width, height } = costume.size;
    return {
      slow: visitor?.fresh ?? true,
      order: files.reveal,
      bare: files.bare,
      painting: {
        id: costume.id,
        base: { file: files.unfinished, width, height },
        physicalSizeCm: costume.physicalSizeCm,
        craquelureNormal: files.craquelure,
      },
    };
  }, [visitor]);
  const placed = useMemo(
    () =>
      placeHangings(variant, monaLisa, {
        hangings: NEXT_ROOM_HANGINGS,
        walls: NEXT_ROOM_WALLS,
        spotScale: NEXT_ROOM_LIGHT.spot,
      }),
    [variant, monaLisa],
  );
  const sconces = useMemo(
    () =>
      // 人物画の壁は、2 枚の間の 1 つだけ。部屋の角の側は付けない（壁の灯の枠に収める。WALL_POOL_SLOTS）
      placeSconces(placed, NEXT_ROOM_WALLS, NEXT_ROOM_DOORWAYS).filter(
        (s) => s.wall.id !== "left" || Math.abs(s.along) < 100,
      ),
    [placed],
  );
  const spots = useMemo(
    () => placed.map((p) => spotUniforms(p.spot)),
    [placed],
  );
  const layouts = useMemo(() => {
    const dimmed = {
      ...wash,
      irradiance: wash.irradiance * NEXT_ROOM_LIGHT.wash,
    };
    return NEXT_ROOM_WALLS.map((wall) =>
      wallLayout(wall, placed, sconces, dimmed),
    );
  }, [placed, sconces, wash]);
  const floorTextures = useFloorTextures();
  const floor = useMemo(() => {
    const sign = uniform(1);
    const spills = placed.map((p) => spotUniforms(p.spill));
    // 壁の光だまりの映り込み（展示室の床と同じ艶）。灯は壁ごとに分け、映り込む先の壁の灯だけを計算する
    const poolsOn = (id: WallId) =>
      placed.filter((p) => p.wall.id === id).map((p) => spotUniforms(p.spot));
    const pools: WallPools = {
      minX: poolsOn("right"),
      maxX: poolsOn("left"),
      minZ: poolsOn("back"),
      maxZ: poolsOn("front"),
    };
    const nodes = oakFloorNodes(floorTextures, floorLook, {
      darken: NEXT_ROOM_LIGHT.floor,
      spills,
      pools,
      // 部屋は回す軸について対称なので、壁の範囲は回しても変わらない
      walls: {
        minX: -NEXT_ROOM.width / 2,
        maxX: NEXT_ROOM.width / 2,
        minZ: TURN_CENTER_Z - NEXT_ROOM.depth / 2,
        maxZ: TURN_CENTER_Z + NEXT_ROOM.depth / 2,
      },
      turn: { sign, centerZ: TURN_CENTER_Z },
    });
    return { nodes, sign, lights: [...spills, ...Object.values(pools).flat()] };
  }, [floorTextures, floorLook, placed]);

  // 部屋と一緒に回す灯。作り直したら、回していない値から始まる
  const lights = useMemo(
    () => ({
      turned: false,
      spots: [
        ...spots,
        ...floor.lights,
        ...layouts.flatMap((layout) => layout.pools.map((pool) => pool.spot)),
      ],
    }),
    [spots, floor, layouts],
  );
  // 部屋の環境の映り込みも、部屋と一緒に回す（回さないと、向きが入れ替わる瞬間に照りが変わる）。
  // 環境は部屋の材質ごとに持たせる。ブラケットの材質は展示室と共有なので、そのまま
  const reflective = useRef(new Set<MeshStandardNodeMaterial>());
  const adopt = useCallback(
    (material: MeshStandardNodeMaterial) => {
      material.envMap = environment;
      material.envMapIntensity = variant.environment;
      material.envMapRotation.y = tourRuntime.roomTurned ? Math.PI : 0;
      material.needsUpdate = true;
      reflective.current.add(material);
      return () => {
        reflective.current.delete(material);
      };
    },
    [environment, variant.environment],
  );
  useEffect(() => {
    const found = new Set<MeshStandardNodeMaterial>();
    room.current?.traverse((object) => {
      const material = (object as Mesh).material as MeshStandardNodeMaterial;
      if (material?.isMeshStandardNodeMaterial && !material.userData.shared)
        found.add(material);
    });
    const leave = [...found].map(adopt);
    return () => {
      for (const done of leave) done();
    };
  }, [adopt]);
  // TourCamera（優先度 0）が位置と向きを決めた後、描画（優先度 1）の前に、同じフレームの中で回す
  useFrame(() => {
    const turned = tourRuntime.roomTurned;
    const angle = turned ? Math.PI : 0;
    if (room.current) room.current.rotation.y = angle;
    for (const material of reflective.current)
      material.envMapRotation.y = angle;
    floor.sign.value = turned ? -1 : 1;
    if (lights.turned !== turned) {
      lights.turned = turned;
      for (const spot of lights.spots) turnSpotUniforms(spot, TURN_CENTER_Z);
    }
  }, 0.5);

  return (
    // 後から載る物（額縁、目が動く絵、来館者の肖像）の材質も、この部屋の環境に入れる（lib/roomEnvironment.ts）
    <RoomEnvironment value={adopt}>
      {/* 隣の部屋は、この部屋の物を描いた後に描く（入口の外は壁に隠れる所が多く、先に描くと隠れる画素まで重い壁紙の計算をする）。
    three.js は group ごとに順番を上書きするので、壁と床のすぐ上の group に付ける */}
      <group ref={room} position={[0, 0, TURN_CENTER_Z]}>
        <group position={[0, 0, -TURN_CENTER_Z]} renderOrder={1}>
          <Sconces sconces={sconces} />
          {NEXT_ROOM_WALLS.map((wall, i) => (
            <RoomWall
              key={wall.id}
              wall={wall}
              textures={textures}
              layout={layouts[i]}
              variant={variant}
              doorway={NEXT_ROOM_DOORWAYS.includes(wall.id)}
            />
          ))}
          <Trim walls={NEXT_ROOM_WALLS} doorways={NEXT_ROOM_DOORWAYS} />
          {placed.map((p, i) => (
            <WallMounted key={p.hanging.id} placed={p}>
              {/* 初めの位置からは見えないので、展示室が出てから読む */}
              <HungPicture
                hanging={p.hanging}
                spot={spots[i]}
                deferImage={p.hanging.id !== activeStop}
                rail={p.rail}
                {...(p.hanging.id === VISITOR_FRAME_ID
                  ? {
                      eyePainting: visitor?.painting ?? null,
                      reveal,
                      onBroken: giveUp,
                    }
                  : {})}
              />
            </WallMounted>
          ))}
          <mesh
            rotation={[-Math.PI / 2, 0, 0]}
            position={[0, FLOOR_Y, TURN_CENTER_Z]}
          >
            <planeGeometry args={[NEXT_ROOM.width, NEXT_ROOM.depth]} />
            <FloorMaterial nodes={floor.nodes} />
          </mesh>
          <Ceiling size={NEXT_ROOM} centerZ={TURN_CENTER_Z} />
        </group>
      </group>
    </RoomEnvironment>
  );
}

// 奥の敷居の先に見える、展示室の写し。隣の部屋の真ん中を軸に 180° 回した所に置く。
// 敷居越しに見えるのは奥の壁の中ほどと床・天井だけで、見る人が近づく前に本物と入れ替わるので、
// 目は動かず、横の壁は作らない
export function GalleryEcho({
  textures,
  variant,
  wash,
  monaLisa,
  monaLisaLip,
  floorLook,
}: RoomProps & { monaLisaLip: FrameLip }) {
  const placed = useMemo(
    () =>
      placeHangings(variant, monaLisa, {
        hangings: ECHO_HANGINGS,
        walls: ECHO_WALLS,
      }),
    [variant, monaLisa],
  );
  const spots = useMemo(
    () => placed.map((p) => spotUniforms(p.spot)),
    [placed],
  );
  const sconces = useMemo(
    () => placeSconces(placed, ECHO_BACK_WALLS, []),
    [placed],
  );
  const layout = useMemo(
    () => wallLayout(ECHO_BACK_WALL, placed, sconces, wash),
    [placed, sconces, wash],
  );
  const floorTextures = useFloorTextures();
  const centerZ = ECHO_WALLS[1].center[2];
  const floorNodes = useMemo(
    () =>
      oakFloorNodes(floorTextures, floorLook, {
        spills: placed.map((p) => spotUniforms(p.spill)),
        walls: {
          minX: -ROOM.width / 2,
          maxX: ROOM.width / 2,
          minZ: centerZ - ROOM.depth / 2,
          maxZ: centerZ + ROOM.depth / 2,
        },
        turn: { sign: uniform(-1), centerZ: TURN_CENTER_Z },
      }),
    [floorTextures, floorLook, placed, centerZ],
  );
  const painting = findPainting("mona-lisa");
  const rail = findRailFrame(painting.id);
  const monaLisaSpot =
    spots[placed.findIndex((p) => p.hanging.id === painting.id)];

  return (
    <group renderOrder={2}>
      <RoomWall
        wall={ECHO_BACK_WALL}
        textures={textures}
        layout={layout}
        variant={variant}
      />
      <Trim walls={ECHO_BACK_WALLS} doorways={NO_DOORWAYS} />
      <Sconces sconces={sconces} />
      {placed.map((p, i) =>
        p.hanging.id === painting.id ? (
          <StopBay
            key={p.hanging.id}
            placed={p}
            variant={variant}
            monaLisa
            deferImage
            spot={spots[i]}
          />
        ) : (
          <WallMounted key={p.hanging.id} placed={p}>
            <HungPicture hanging={p.hanging} spot={spots[i]} deferImage />
          </WallMounted>
        ),
      )}
      <AfterReady>
        <group position={[0, 0, 2 * TURN_CENTER_Z]} rotation={[0, Math.PI, 0]}>
          {rail && <RailFrame meta={rail} spot={monaLisaSpot} />}
          <StillPainting
            painting={painting}
            spot={monaLisaSpot}
            frameLip={monaLisaLip}
          />
        </group>
      </AfterReady>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, FLOOR_Y, centerZ]}>
        <planeGeometry args={[ROOM.width, ROOM.depth]} />
        <FloorMaterial nodes={floorNodes} />
      </mesh>
      <Ceiling centerZ={centerZ} />
    </group>
  );
}
