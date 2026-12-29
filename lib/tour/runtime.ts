import { Vector3 } from "three/webgpu";
import { create } from "zustand";
import { smoothstep } from "./motion";

// 見て回る動きの状態（段階 5b）。
// 毎フレーム変わる値は、React の再描画を起こさないように、ふつうのオブジェクトに置く（TourCamera が書き、照明・ピント・目が読む）。
// 画面の表示（矢印など）が使う値だけ zustand に置く

// 見つめている絵の外で、ぼけが最も強くなるまでの、壁の上の幅（cm）。画面の割合で決めると、
// 絵の前に立ったとき、壁紙の模様が絵の周りだけ丸く残って見える
export const PAINTING_FADE_CM = 160;

export const tourRuntime = {
  // 立ち止まる作品の id（一周の順）
  stopIds: [] as string[],
  // 歩いているか
  walking: false,
  // 近づいている作品（止まっているときはその作品。遠い間は -1）
  approaching: -1,
  // 目が動かない作品（材質の中の光だけで照らす）の id
  stillIds: [] as string[],
  // 本物の灯と床の映り込みが、どの作品にあり、どれだけ強いか（0〜1）
  light: { stop: 0, level: 1 },
  // 隣の部屋の向き。false: 手前の敷居がこの部屋の入口につながる（出ていく側）、
  // true: 奥の敷居がつながる（入ってくる側）。lib/nextRoom.ts
  roomTurned: false,
  // ピントを合わせる点（部屋の座標）
  focus: new Vector3(),
  // 下描きから仕上がっていく途中の枠の id（その間は、まばたきをしない）
  revealing: null as string | null,
  // 見つめている物（絵、出入り口）: 中心（部屋の座標）、縁までの距離と、その外でぼけが強まりきる幅（cm）、
  // 見つめている割合（0〜1）。
  // 同じ距離に並ぶ隣の絵まで鮮明に見えないように、この外をぼかす
  regard: {
    center: new Vector3(),
    radiusCm: 60,
    fadeCm: PAINTING_FADE_CM,
    // 縦に長い物（出入り口）は、横の距離だけで測る
    tall: false,
    share: 1,
  },
};

// 灯を弱めきる・強めきるまでの時間（秒）
const LIGHT_S = 2.6;

// 灯は、歩き出すと今の作品で弱まり、消えたところで行く先の作品へ移って強まる。
// 途中で行く先が変わっても、強さは続いて変わる
export function advanceLight(goal: number, dt: number) {
  const { light } = tourRuntime;
  if (light.stop !== goal) {
    light.level = Math.max(0, light.level - dt / LIGHT_S);
    if (light.level === 0) light.stop = goal;
  } else light.level = Math.min(1, light.level + dt / LIGHT_S);
}

// 本物のスポットライト（1 灯）をどの作品に置き、どれだけの強さにするか。弱めた分は、その作品の材質の中の光が補う
export function realLightState(): { stop: number; weight: number } {
  const { stop } = tourRuntime.light;
  // 目が動かない作品は、材質の中の光だけで照らす
  const still = tourRuntime.stillIds.includes(tourRuntime.stopIds[stop]);
  return { stop, weight: still ? 0 : poolWeight() };
}

// 床の映り込みの強さ（0 のときに、映り込ませる壁を入れ替える）
export function poolWeight(): number {
  return smoothstep(0, 1, tourRuntime.light.level);
}

// 次へ（+1）・戻る（-1）・その id の作品へ
export type TourRequest = 1 | -1 | string;

type TourUi = {
  // 止まっている作品（歩いている間は、最後に止まった作品）
  stopId: string | null;
  walking: boolean;
  // 歩く依頼。TourCamera が受け取って消す
  requests: TourRequest[];
  request: (wanted: TourRequest) => void;
  set: (state: Partial<Pick<TourUi, "stopId" | "walking">>) => void;
};

export const useTourStore = create<TourUi>((set) => ({
  stopId: null,
  walking: false,
  requests: [],
  request: (wanted) =>
    set((state) => ({ requests: [...state.requests, wanted] })),
  set: (state) => set(state),
}));
