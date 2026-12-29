import {
  BACK_WALL_Z,
  dummy,
  EYE_LINE_CM,
  findWall,
  HANGINGS,
  type Hanging,
  ROOM,
  VISITOR_FRAME_ID,
  WALL_THICKNESS_CM,
  WALLS,
  type Wall,
} from "@/lib/galleryRoom";
import { costumeFiles, costumes } from "@/lib/portrait/costume";

// 入口の向こうの、隣の展示室（風景画と、来館者の肖像・人物画の部屋）。敷居をまたいで入り、奥の敷居をまたぐと展示室の入口へ戻る。
//
//   上から見た図（下が +z）
//        展示室（モナリザ）
//     ───── 手前の敷居 ─────
//     右                    左
//    [風車]               [来館者の肖像]（止まって鑑賞する）
//    [デルフト眺望]
//    [アーフェルカンプ]   [白貂を抱く貴婦人]（止まって鑑賞する）
//     ───── 奥の敷居 ─────
//        展示室の写し（中は同じ部屋。敷居越しに見える所だけ）
//
// 一周のつなぎ方: 展示室の出入り口は 1 つなので、隣の部屋の真ん中を軸に 180° 回すと、
// 奥の敷居が展示室の入口に重なり、奥の敷居の先にあった写しが本物の展示室に重なる。
// どちらの敷居も画面に入らない所で（歩き出すときか、着いたとき）、隣の部屋と見る人を一緒に 180° 回す。
// 見る人から見える物は回す前と後で同じなので、切り替わりは見えない（TourCamera、GalleryRoom の NextRoom）

// 横の壁に 2 枚を並べて、どちらの前に立っても、もう 1 枚と部屋の角が画面に入らない奥行き
export const NEXT_ROOM = { width: 700, depth: 900 };
// 止まって鑑賞する 2 枚の、壁の中心からの距離（cm）
const STOP_ALONG_CM = 185;
const FRONT_Z = findWall("front").center[2];
// 隣の展示室の始まり（手前の壁の裏の面）と、180° 回す軸
export const NEXT_ROOM_START_Z = FRONT_Z + WALL_THICKNESS_CM;
export const TURN_CENTER_Z = NEXT_ROOM_START_Z + NEXT_ROOM.depth / 2;
// 敷居（壁の厚みの真ん中）の z: 手前と奥
export const NEAR_SILL_Z = FRONT_Z + WALL_THICKNESS_CM / 2;
export const FAR_SILL_Z = 2 * TURN_CENTER_Z - NEAR_SILL_Z;

// 隣の展示室の壁。壁の名前は、手前の敷居から入って奥を向いた人から見た向き
export const NEXT_ROOM_WALLS: Wall[] = (() => {
  const y = findWall("front").center[1];
  const height = ROOM.height;
  return [
    // 奥の敷居のある壁
    {
      id: "front",
      center: [0, y, NEXT_ROOM_START_Z + NEXT_ROOM.depth],
      normal: [0, 0, -1],
      length: NEXT_ROOM.width,
      height,
    },
    {
      id: "left",
      center: [NEXT_ROOM.width / 2, y, TURN_CENTER_Z],
      normal: [-1, 0, 0],
      length: NEXT_ROOM.depth,
      height,
    },
    // 手前の敷居のある壁（展示室の入口の壁の裏）
    {
      id: "back",
      center: [0, y, NEXT_ROOM_START_Z],
      normal: [0, 0, 1],
      length: NEXT_ROOM.width,
      height,
    },
    {
      id: "right",
      center: [-NEXT_ROOM.width / 2, y, TURN_CENTER_Z],
      normal: [1, 0, 0],
      length: NEXT_ROOM.depth,
      height,
    },
  ];
})();

export const NEXT_ROOM_HANGINGS: Hanging[] = [
  // 止まって鑑賞する 2 枚の人物画。同じ壁に並べ、手前の敷居から奥の敷居へ、壁に沿って順に見る。
  // 1 枚目は来館者の肖像の枠。頭部が下描きのままの絵を掛けておき、来館者の絵が出来たら入れ替える（components/canvas/NextRoom.tsx）
  {
    ...dummy(
      VISITOR_FRAME_ID,
      "left",
      -STOP_ALONG_CM,
      costumes[0].title,
      "",
      costumes[0].physicalSizeCm.width,
      costumes[0].physicalSizeCm.height,
      "giltNarrow",
    ),
    image: costumeFiles(costumes[0].id).unfinished,
    rail: costumes[0].frame,
    centerHeight: EYE_LINE_CM,
    light: 1.35,
  },
  {
    ...dummy(
      "lady-with-an-ermine",
      "left",
      STOP_ALONG_CM,
      "白貂を抱く貴婦人",
      "レオナルド・ダ・ヴィンチ",
      40.3,
      54.8,
      "giltNarrow",
    ),
    centerHeight: EYE_LINE_CM,
    light: 1.35,
  },
  dummy(
    "windmill-wijk",
    "right",
    -285,
    "ワイク・バイ・ドゥールステーデの風車",
    "ロイスダール",
    101,
    83,
    "gilt",
  ),
  dummy(
    "view-of-delft",
    "right",
    0,
    "デルフト眺望",
    "フェルメール",
    117.5,
    96.5,
    "gilt",
  ),
  dummy(
    "winter-landscape",
    "right",
    280,
    "スケートをする人々のいる冬景色",
    "アーフェルカンプ",
    131.9,
    77.3,
    "ebony",
  ),
  dummy(
    "avenue-middelharnis",
    "front",
    -215,
    "ミッデルハルニスの並木道",
    "ホッベマ",
    141,
    103.5,
    "gilt",
  ),
  dummy(
    "little-street",
    "front",
    205,
    "小路",
    "フェルメール",
    44,
    54.3,
    "ebony",
  ),
  dummy(
    "bleaching-haarlem",
    "back",
    -205,
    "ハールレムの漂白場",
    "ロイスダール",
    55.2,
    62.2,
    "giltNarrow",
  ),
  dummy(
    "courtyard-delft",
    "back",
    205,
    "デルフトの中庭",
    "ピーテル・デ・ホーホ",
    60,
    73.5,
    "ebony",
  ),
];

// 隣の部屋の真ん中を軸に 180° 回した壁
function turnedWall(wall: Wall): Wall {
  const [x, y, z] = wall.center;
  return {
    ...wall,
    center: [-x, y, 2 * TURN_CENTER_Z - z],
    normal: [-wall.normal[0], wall.normal[1], -wall.normal[2]],
  };
}

// 奥の敷居の先に見える、展示室の写し。隣の部屋から敷居越しに見えるのは、奥の壁の中ほどと床・天井だけ
export const ECHO_WALLS: Wall[] = WALLS.map(turnedWall);
export const ECHO_HANGINGS: Hanging[] = HANGINGS.filter(
  (h) => h.wall === "back",
);

export function inNextRoom(z: number): boolean {
  return z > NEAR_SILL_Z;
}

// 今いる部屋の壁の範囲（足音の反射。lib/footsteps.ts）
export function roomBoundsAt(z: number) {
  const room = inNextRoom(z)
    ? { ...NEXT_ROOM, startZ: NEXT_ROOM_START_Z }
    : { ...ROOM, startZ: BACK_WALL_Z };
  return {
    minX: -room.width / 2,
    maxX: room.width / 2,
    minZ: room.startZ,
    maxZ: room.startZ + room.depth,
  };
}
