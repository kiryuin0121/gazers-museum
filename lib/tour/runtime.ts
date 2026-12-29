import { Vector3 } from "three/webgpu";
import { create } from "zustand";
import { smoothstep } from "./motion";

// 見て回る動きの状態（段階 5b）。
// 毎フレーム変わる値は、React の再描画を起こさないように、ふつうのオブジェクトに置く（TourCamera が書き、照明・ピント・目が読む）。
// 画面の表示（矢印など）が使う値だけ zustand に置く

export const tourRuntime = {
  // 一周の道筋の上の位置（弧長、cm）と、作品の鑑賞位置の弧長（一周の長さを含む）
  s: 0,
  stopS: [] as number[],
  length: 1,
  stopIds: [] as string[],
  // 歩いているか
  walking: false,
  // 歩いている向きの、次に着く作品（止まっているときはその作品）
  approaching: -1,
  // 目が動かない作品（材質の中の光だけで照らす）の id
  stillIds: [] as string[],
  // 隣の部屋の向き。false: 手前の敷居がこの部屋の入口につながる（出ていく側）、
  // true: 奥の敷居がつながる（入ってくる側）。lib/nextRoom.ts
  roomTurned: false,
  // ピントを合わせる点（部屋の座標）
  focus: new Vector3(),
  // 下描きから仕上がっていく途中の枠の id（その間は、まばたきをしない）
  revealing: null as string | null,
  // 部屋全体を見渡している割合（0〜1）。敷居をまたぐ間は、手前から奥までピントが合って見える
  overview: 0,
};

// 2 つの作品の間のどこにいるか: s を含む区間の作品 a（後ろ）と b（前）、その間の割合（0〜1）。向きによらない
export function tourLeg(): { a: number; b: number; frac: number } {
  const { s, stopS, length } = tourRuntime;
  const n = stopS.length;
  if (n === 0) return { a: 0, b: 0, frac: 0 };
  const local = ((((s - stopS[0]) % length) + length) % length) + stopS[0];
  let a = n - 1;
  for (let i = 0; i < n; i++) if (stopS[i] <= local + 1e-6) a = i;
  const b = (a + 1) % n;
  const s0 = stopS[a];
  const s1 = b === 0 ? stopS[0] + length : stopS[b];
  return { a, b, frac: Math.min(1, Math.max(0, (local - s0) / (s1 - s0))) };
}

// 本物のスポットライト（1 灯）をどの作品に置き、どれだけの強さにするか。
// 前半は後ろの作品で弱まり、後半は前の作品で強まる。弱めた分は、その作品の材質の中の光が補う
export function realLightState(): { stop: number; weight: number } {
  const { a, b, frac } = tourLeg();
  const stop = frac < 0.5 ? a : b;
  // 目が動かない作品は、材質の中の光だけで照らす
  if (tourRuntime.stillIds.includes(tourRuntime.stopIds[stop]))
    return { stop, weight: 0 };
  return {
    stop,
    weight:
      frac < 0.5
        ? 1 - smoothstep(0.1, 0.45, frac)
        : smoothstep(0.55, 0.9, frac),
  };
}

// 床の映り込みの強さ（区間の中ほどで 0。映り込ませる壁をそこで入れ替える）
export function poolWeight(): number {
  const { frac } = tourLeg();
  return smoothstep(0, 0.35, Math.abs(frac - 0.5));
}

type TourUi = {
  // 止まっている作品（歩いている間は、最後に止まった作品）
  stopId: string | null;
  walking: boolean;
  // 次へ（+1）・戻る（-1）の依頼。TourCamera が受け取って消す
  requests: number[];
  request: (direction: 1 | -1) => void;
  set: (state: Partial<Pick<TourUi, "stopId" | "walking">>) => void;
};

export const useTourStore = create<TourUi>((set) => ({
  stopId: null,
  walking: false,
  requests: [],
  request: (direction) =>
    set((state) => ({ requests: [...state.requests, direction] })),
  set: (state) => set(state),
}));
