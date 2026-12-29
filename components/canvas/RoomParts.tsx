"use client";

import { useEffect, useMemo } from "react";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import {
  abs,
  color,
  float,
  mix,
  normalWorldGeometry,
  positionWorld,
  smoothstep,
} from "three/tsl";
import {
  DoubleSide,
  NoColorSpace,
  RepeatWrapping,
  Shape,
  ShapeGeometry,
  SRGBColorSpace,
  type Texture,
} from "three/webgpu";
import { useDecodedTexture } from "@/lib/decodedTexture";
import {
  CEILING_Y,
  DOORWAY,
  FLOOR_Y,
  FRIEZE_COLOR,
  PICTURE_RAIL_CM,
  ROOM,
  VIEWER_EYE_HEIGHT_CM,
  WALL_THICKNESS_CM,
  WALLS,
  type Wall,
  type WallId,
  wallYaw,
} from "@/lib/galleryRoom";
import type { GalleryVariant } from "@/lib/galleryVariants";
import { buildProfileRun } from "@/lib/moulding";
import { type Painting as PaintingData, paintings } from "@/lib/paintings";
import {
  FRAME_HANG_GAP_CM,
  PANEL_DEPTH_CM,
  type PlacedHanging,
  wallLighting,
} from "@/lib/roomLayout";
import { type PlacedSconce, sconceWallPools } from "@/lib/sconces";
import { stopSpotUniforms } from "@/lib/tour/stopLights";
import {
  type DamaskWallLayout,
  type DamaskWallTextures,
  damaskWallNodes,
} from "@/shaders/damaskWall";
import {
  type OakLook,
  type OakTextures,
  type oakFloorNodes,
  oakSillNodes,
} from "@/shaders/oakFloor";
import { panelSurfaceNodes } from "@/shaders/panelSurface";
import {
  litSurface,
  type SpotUniforms,
  spotDirection,
  spotIrradiance,
  spotUniforms,
} from "@/shaders/virtualLight";
import HungPicture from "./HungPicture";

// 展示室・隣の部屋・敷居の先の写しで共通の部品（壁・床の材質・天井・巾木と枠・敷居・台座）

// 壁紙の柄の 1 周期の実寸（cm）。tools/wallpaper/make_damask_tile.py の出力に合わせる
const DAMASK_PERIOD_CM = { x: 46, y: 59.9 };
// 紙の繊維の質感の 1 周期（cm）
const PAPER_PERIOD_CM = 22;
// 台座の角の丸み（cm）。完全に鋭い角は CG の基本形状に見えるので、縁に細い光が乗る程度に丸める
const PANEL_CORNER_RADIUS_CM = 0.4;
// 巾木の断面 [手前への出, 高さ]（cm）。平らな板の上に、丸い面取りと段
// 下端は床より少し下から始める（床と同じ高さの面があると、重なってちらつき、明るい線に見える）
const BASEBOARD_PROFILE: [number, number][] = [
  [0, -0.5],
  [1.8, -0.5],
  [1.8, 13],
  [1.6, 14],
  [1.6, 15.2],
  [1.2, 16.2],
  [0.6, 17],
  [0, 17.4],
];
// 廻り縁の断面（床から 380cm）: 高さ 8cm・出 5cm。玉縁の上面がブラケットの上向きの光を細く拾う
const PICTURE_RAIL_PROFILE: [number, number][] = [
  [0, 0],
  [2.5, 0],
  [3.5, 1.2],
  [4.6, 2.8],
  [5, 4.2],
  [4.6, 5.6],
  [3.4, 6.6],
  [2.2, 7.2],
  [2.2, 8],
  [0, 8],
];
// 廻り縁より上は、柄の無い艶消しのフリーズ（壁紙と同じ光を受ける。壁の中心からの高さ）
const WALL_FRIEZE = {
  fromY: PICTURE_RAIL_CM + 8 - ROOM.height / 2,
  color: FRIEZE_COLOR,
};
// 入口の枠の断面 [手前への出, 幅]（cm）。開口の縁から外へ
const CASING_PROFILE: [number, number][] = [
  [0, 0],
  [2.6, 0],
  [2.8, 0.6],
  [2.4, 1.4],
  [2.4, 3.6],
  [1.9, 4.2],
  [2.1, 7.5],
  [2.6, 9.6],
  [2.2, 11.2],
  [1.6, 11.8],
  [0, 12],
];

// 壁紙に焼き込む光の値（uniform）をまとめる: 掛けた絵の光だまり、ブラケットの光の扇、壁をなでる光
export function wallLayout(
  wall: Wall,
  placed: PlacedHanging[],
  sconces: PlacedSconce[],
  wash: DamaskWallLayout["wash"],
): DamaskWallLayout {
  const { panels, pools } = wallLighting(placed, wall.id);
  return {
    bounds: { width: wall.length, height: wall.height },
    periodCm: DAMASK_PERIOD_CM,
    paperPeriodCm: PAPER_PERIOD_CM,
    frieze: WALL_FRIEZE,
    panels,
    pools: [...pools, ...sconceWallPools(sconces, wall.id)].map((pool) => ({
      ...pool,
      spot: spotUniforms(pool.spot),
    })),
    wash,
  };
}

// 壁の座標系（右・上・手前）に置く。額縁の裏の中心が原点
export function WallMounted({
  placed,
  children,
}: {
  placed: PlacedHanging;
  children: React.ReactNode;
}) {
  return (
    <group position={placed.frameBack} rotation={[0, placed.yaw, 0]}>
      {children}
    </group>
  );
}

// 壁（ダマスク柄の壁紙）。入口のある手前の壁は、開口を切り抜いた形
export function RoomWall({
  wall,
  textures,
  layout,
  variant,
  doorway = false,
}: {
  // 入口の開口を抜くか
  doorway?: boolean;
  wall: Wall;
  textures: DamaskWallTextures;
  layout: DamaskWallLayout;
  variant: GalleryVariant;
}) {
  const nodes = useMemo(
    () => damaskWallNodes(textures, layout, variant.wall),
    [textures, layout, variant.wall],
  );
  const geometry = useMemo(() => {
    const halfW = wall.length / 2;
    const halfH = wall.height / 2;
    const shape = new Shape();
    shape.moveTo(-halfW, -halfH);
    if (doorway) {
      const doorTop = -halfH + DOORWAY.height;
      shape.lineTo(-DOORWAY.width / 2, -halfH);
      shape.lineTo(-DOORWAY.width / 2, doorTop);
      shape.lineTo(DOORWAY.width / 2, doorTop);
      shape.lineTo(DOORWAY.width / 2, -halfH);
    }
    shape.lineTo(halfW, -halfH);
    shape.lineTo(halfW, halfH);
    shape.lineTo(-halfW, halfH);
    shape.lineTo(-halfW, -halfH);
    return new ShapeGeometry(shape);
  }, [wall, doorway]);
  useEffect(() => () => geometry.dispose(), [geometry]);

  return (
    <mesh
      geometry={geometry}
      position={wall.center}
      rotation={[0, wallYaw(wall), 0]}
      receiveShadow
    >
      <meshStandardNodeMaterial
        colorNode={nodes.colorNode}
        roughnessNode={nodes.roughnessNode}
        normalNode={nodes.normalNode}
        emissiveNode={nodes.emissiveNode}
      />
    </mesh>
  );
}

// 目元の層がある作品（モナリザ以外。モナリザは Scene が置く）
function eyePaintingFor(id: string): PaintingData | null {
  if (id === "mona-lisa") return null;
  return paintings.find((p) => p.id === id && p.eyeLayers) ?? null;
}

// 目が動く作品の場所: 台座と、掛けた絵（モナリザの額縁と絵は Scene が置く）。
// 照らす光は、本物のスポットライト（TourSpotLight、作品の間を移る 1 灯）と、材質の中で計算する同じ光の和
export function StopBay({
  placed,
  variant,
  monaLisa,
  deferImage,
  spot,
}: {
  placed: PlacedHanging;
  variant: GalleryVariant;
  monaLisa: boolean;
  deferImage: boolean;
  // 照らす光を外から渡す（本物の灯が来ない、展示室の写し）
  spot?: SpotUniforms;
}) {
  const panel = placed.panel as { width: number; height: number };
  const geometry = useMemo(
    () =>
      new RoundedBoxGeometry(
        panel.width,
        panel.height,
        PANEL_DEPTH_CM,
        4,
        PANEL_CORNER_RADIUS_CM,
      ),
    [panel.width, panel.height],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);

  // 材質の中で計算する、この作品のスポットライト（本物の灯が照らしている分だけ弱まる。lib/tour/stopLights.ts）
  const virtualSpot = useMemo(
    () => spot ?? stopSpotUniforms(placed.hanging.id, placed.spot),
    [spot, placed.hanging.id, placed.spot],
  );
  // 台座の表面: 凹凸の無い艶消しの塗装。光のこぼれ（焼き込み）と、材質の中のスポットライトを受ける
  const surface = useMemo(() => {
    const nodes = panelSurfaceNodes(variant.panel, placed.frameOuter);
    const lit = (spot: ReturnType<typeof spotUniforms>) =>
      litSurface({
        irradiance: spotIrradiance(spot),
        lightDir: spotDirection(spot),
        albedo: nodes.colorNode,
        roughness: nodes.roughnessNode,
      });
    return {
      ...nodes,
      emissiveNode: lit(spotUniforms(placed.spill)).add(lit(virtualSpot)),
    };
  }, [variant.panel, placed, virtualSpot]);

  return (
    <WallMounted placed={placed}>
      {/* 台座（凹凸の無い艶消しの板）。額縁の裏から、掛ける隙間と台座の厚みの分だけ奥 */}
      <mesh
        geometry={geometry}
        position={[0, 0, -FRAME_HANG_GAP_CM - PANEL_DEPTH_CM / 2]}
        receiveShadow
      >
        <meshStandardNodeMaterial
          colorNode={surface.colorNode}
          roughnessNode={surface.roughnessNode}
          emissiveNode={surface.emissiveNode}
        />
      </mesh>
      {!monaLisa && (
        <HungPicture
          hanging={placed.hanging}
          spot={virtualSpot}
          rail={placed.rail}
          castShadow
          deferImage={deferImage}
          eyePainting={eyePaintingFor(placed.hanging.id)}
        />
      )}
    </WallMounted>
  );
}

export const FLOOR_TEXTURE_FILES = [
  "/textures/floor/color.webp",
  "/textures/floor/wood.webp",
  "/textures/floor/normal.webp",
];

// 床の板の素材。部屋と隣の部屋で共有する
export function useFloorTextures(): OakTextures {
  const [color, wood, normal] = useDecodedTexture(
    FLOOR_TEXTURE_FILES,
    (textures) => {
      (textures as Texture[]).forEach((texture, i) => {
        texture.wrapS = RepeatWrapping;
        texture.wrapT = RepeatWrapping;
        texture.colorSpace = i === 0 ? SRGBColorSpace : NoColorSpace;
        texture.anisotropy = 8;
      });
    },
  );
  return useMemo(() => ({ color, wood, normal }), [color, wood, normal]);
}

// 床の見た目の既定（比較画像でユーザーが決める: 明るさ・彩度・艶）
// 明るさの倍率と、奥の壁を正面から撮った画面の床の L*（tools/review/measure_floor.py）:
// 1 → 22、0.6 → 15（トーンマッピングで比例しない。おおよそ L* ≈ 22 × 倍率^0.75）
export const DEFAULT_FLOOR_LOOK: OakLook = {
  level: 0.39,
  saturation: 0.45,
  gloss: 0.6,
};

export function FloorMaterial({
  nodes,
}: {
  nodes: ReturnType<typeof oakFloorNodes>;
}) {
  return (
    <meshStandardNodeMaterial
      colorNode={nodes.colorNode}
      roughnessNode={nodes.roughnessNode}
      normalNode={nodes.normalNode}
      emissiveNode={nodes.emissiveNode}
    />
  );
}

// 天井: 光の当たらない、艶消しの暗い面
export function Ceiling({
  size = ROOM,
  centerZ = WALLS[1].center[2],
}: {
  size?: { width: number; depth: number };
  centerZ?: number;
}) {
  return (
    <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, CEILING_Y, centerZ]}>
      <planeGeometry args={[size.width, size.depth]} />
      <meshStandardNodeMaterial
        color={CEILING_COLOR}
        emissive={CEILING_COLOR}
        emissiveIntensity={0.8}
        roughness={1}
      />
    </mesh>
  );
}

// 部屋の配色（参考画像 3 の展示室にならい、青と金でまとめる）
// - 巾木・入口の枠・入口の内側: 台座と同じ紺の半艶の塗装
// - 天井: 暗い紺の艶消し（黒にすると、部屋の上が抜けた穴に見える）
export const TRIM_COLOR = "#25335c";
const TRIM_EMISSIVE = "#05070f";
// 入口の枠と内側に、両側の部屋から回り込む光。面の向きで明るさを変え、枠の段と厚みが読めるようにする
// （真っ黒な帯に見えると、敷居をまたぐときに画面の両端が安っぽくなる）。左右・前後に対称なので、部屋を回しても変わらない
const doorwayGlow = () =>
  color("#0d121e")
    .mul(abs(normalWorldGeometry.x).mul(0.55).add(0.6))
    // 目の高さから上は、光が届きにくく暗くなる
    .mul(
      mix(
        float(1),
        float(0.6),
        smoothstep(
          FLOOR_Y + VIEWER_EYE_HEIGHT_CM * 0.7,
          FLOOR_Y + DOORWAY.height,
          positionWorld.y,
        ),
      ),
    );
// 廻り縁は巾木よりわずかに明るく（暗い線ではなく付け材として読めるように）
const RAIL_COLOR = "#2a3a68";
export const CEILING_COLOR = "#141a28";

// 巾木と入口の枠（紺の塗装、半艶）
export function Trim({
  walls,
  doorways,
}: {
  walls: Wall[];
  doorways: WallId[];
}) {
  const glow = useMemo(doorwayGlow, []);
  const parts = useMemo(() => {
    const items: {
      key: string;
      wall: Wall;
      length: number;
      // 壁の座標（右・上）での中心と、z 軸まわりの回転
      at: [number, number];
      rotationZ: number;
      profile: [number, number][];
      out: number;
      caps: boolean;
    }[] = [];
    const casingWidth = 12;
    for (const wall of walls) {
      const floor = -wall.height / 2;
      if (doorways.includes(wall.id)) {
        const inner = DOORWAY.width / 2 + casingWidth;
        const length = wall.length / 2 - inner;
        for (const side of [-1, 1]) {
          items.push({
            key: `base-${wall.id}-${side}`,
            wall,
            length,
            at: [side * (inner + length / 2), floor],
            rotationZ: 0,
            profile: BASEBOARD_PROFILE,
            out: 0,
            caps: false,
          });
        }
        // 入口の枠: 左右の縦枠と、上の横枠（横枠は縦枠の上に載り、少し厚い）
        for (const side of [-1, 1]) {
          items.push({
            key: `casing-${wall.id}-${side}`,
            wall,
            length: DOORWAY.height,
            at: [(side * DOORWAY.width) / 2, floor + DOORWAY.height / 2],
            rotationZ: side < 0 ? Math.PI / 2 : -Math.PI / 2,
            profile: CASING_PROFILE,
            out: 0,
            caps: false,
          });
        }
        items.push({
          key: `casing-head-${wall.id}`,
          wall,
          length: DOORWAY.width + casingWidth * 2 + 1.2,
          at: [0, floor + DOORWAY.height],
          rotationZ: 0,
          profile: CASING_PROFILE.map(([d, h]) => [d * 1.12, h * 1.1]),
          out: 0,
          caps: true,
        });
      } else {
        items.push({
          key: `base-${wall.id}`,
          wall,
          length: wall.length,
          at: [0, floor],
          rotationZ: 0,
          profile: BASEBOARD_PROFILE,
          out: 0,
          caps: false,
        });
      }
    }
    // 廻り縁（どの壁も端から端まで）
    for (const wall of walls) {
      items.push({
        key: `rail-${wall.id}`,
        wall,
        length: wall.length,
        at: [0, -wall.height / 2 + PICTURE_RAIL_CM],
        rotationZ: 0,
        profile: PICTURE_RAIL_PROFILE,
        out: 0,
        caps: false,
      });
    }
    return items.map((item) => ({
      ...item,
      geometry: buildProfileRun(item.length, item.profile, item.caps),
    }));
  }, [walls, doorways]);
  useEffect(
    () => () => {
      for (const part of parts) part.geometry.dispose();
    },
    [parts],
  );

  return (
    <>
      {parts.map((part) => (
        <group
          key={part.key}
          position={part.wall.center}
          rotation={[0, wallYaw(part.wall), 0]}
        >
          <mesh
            geometry={part.geometry}
            position={[part.at[0], part.at[1], part.out]}
            rotation={[0, 0, part.rotationZ]}
          >
            {/* 壁をなでる光の照り返しを受けて、黒に潰れない暗い塗装 */}
            {part.key.startsWith("casing-") ? (
              <meshStandardNodeMaterial
                color={TRIM_COLOR}
                emissiveNode={glow}
                roughness={0.34}
                side={DoubleSide}
              />
            ) : (
              <meshStandardNodeMaterial
                color={part.key.startsWith("rail-") ? RAIL_COLOR : TRIM_COLOR}
                emissive={TRIM_EMISSIVE}
                roughness={0.34}
                side={DoubleSide}
              />
            )}
          </mesh>
        </group>
      ))}
    </>
  );
}

// 敷居: 入口の開口の内側（壁の厚み）と、床の見切り板
export function Sill({ wall, look }: { wall: Wall; look: OakLook }) {
  const textures = useFloorTextures();
  const board = useMemo(
    () => oakSillNodes(textures, look, DOORWAY.width),
    [textures, look],
  );
  const glow = useMemo(doorwayGlow, []);
  const floor = -wall.height / 2;
  const half = DOORWAY.width / 2;
  return (
    <group position={wall.center} rotation={[0, wallYaw(wall), 0]}>
      {[-1, 1].map((side) => (
        <mesh
          key={side}
          position={[
            side * half,
            floor + DOORWAY.height / 2,
            -WALL_THICKNESS_CM / 2,
          ]}
          rotation={[0, (-side * Math.PI) / 2, 0]}
        >
          <planeGeometry args={[WALL_THICKNESS_CM, DOORWAY.height]} />
          <meshStandardNodeMaterial
            color={TRIM_COLOR}
            emissiveNode={glow}
            roughness={0.5}
          />
        </mesh>
      ))}
      <mesh
        position={[0, floor + DOORWAY.height, -WALL_THICKNESS_CM / 2]}
        rotation={[Math.PI / 2, 0, 0]}
      >
        <planeGeometry args={[DOORWAY.width, WALL_THICKNESS_CM]} />
        <meshStandardNodeMaterial
          color={TRIM_COLOR}
          emissiveNode={glow}
          roughness={0.5}
        />
      </mesh>
      <mesh
        position={[0, floor + 0.4, -WALL_THICKNESS_CM / 2]}
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <planeGeometry args={[DOORWAY.width, WALL_THICKNESS_CM]} />
        <meshStandardNodeMaterial {...board} />
      </mesh>
    </group>
  );
}
