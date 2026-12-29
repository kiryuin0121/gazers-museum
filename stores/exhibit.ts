import { create } from "zustand";
import { paintings } from "@/lib/paintings";

// 展示の入場の状態。Canvas の中（描画の準備ができたか）と外の HTML（ローディング画面、BGM）で共有する
type ExhibitState = {
  // 素材の読み込みとシェーダーの準備が終わり、描画が落ち着いた
  ready: boolean;
  // 入場した（ローディング画面を閉じた）。ブラウザは操作の後でないと音を鳴らせないので、BGM はここから始める
  entered: boolean;
  setReady: () => void;
  enter: () => void;
  // 目が動く絵に入れ替わった作品の id（目元の層を裏で読み、コンパイルし終えた。2026-12-11）。
  // 作品ごとの読み込みとコンパイルを一度に走らせず、1 枚ずつ順に行うのに使う
  eyesShown: string[];
  markEyesShown: (id: string) => void;
};

export const useExhibitStore = create<ExhibitState>((set) => ({
  ready: false,
  entered: false,
  setReady: () => set({ ready: true }),
  enter: () => set({ entered: true }),
  eyesShown: [],
  markEyesShown: (id) =>
    set((state) =>
      state.eyesShown.includes(id)
        ? state
        : { eyesShown: [...state.eyesShown, id] },
    ),
}));

// 目元の層を裏で読む順番（鑑賞を始める作品を先に）。その前の作品が入れ替わってから読み始める
export const EYE_LOAD_ORDER = paintings.map(({ id }) => id);
export function eyesLoadAfter(id: string): string | null {
  const i = EYE_LOAD_ORDER.indexOf(id);
  // 一覧に無い絵（来館者の肖像）は、最後に読む
  if (i < 0) return EYE_LOAD_ORDER[EYE_LOAD_ORDER.length - 1];
  return i > 0 ? EYE_LOAD_ORDER[i - 1] : null;
}
