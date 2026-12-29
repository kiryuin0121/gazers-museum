import { create } from "zustand";
import { releaseTextures } from "@/lib/decodedTexture";
import {
  CommissionError,
  type CommissionStage,
  commission,
} from "@/lib/portrait/commission";
import type { PublicCostume } from "@/lib/portrait/costume";
import type { FacePoints } from "@/lib/portrait/faceMesh";
import type { PortraitFailure } from "@/lib/portrait/protocol";
import {
  type OpenPortrait,
  openPortrait,
  type PortraitRecord,
  portraitStore,
} from "@/lib/portrait/store";
import { Studio } from "@/lib/portrait/studio";

// 来館者の絵の状態。撮影の画面（components/portrait）と、展示室の額縁（NextRoom）で共有する
// fresh: 今回の鑑賞の間に描いた絵か（額縁の前で、下描きから仕上がるところを見せる）
type Hung = OpenPortrait & { id: string; costumeId: string; fresh: boolean };

// 外した絵の画像は、額縁から外れた後に手放す
function release(hung: Hung | null) {
  if (!hung) return;
  window.setTimeout(() => {
    releaseTextures(hung.urls);
    for (const url of hung.urls) URL.revokeObjectURL(url);
  }, 5000);
}

type PortraitState = {
  // 制作を受け付けているか（サーバーに聞くまでは false）
  enabled: boolean;
  // 額縁に掛かっている来館者の絵
  hung: Hung | null;
  // 制作の進み具合（null = 制作していない）
  stage: CommissionStage | null;
  failure: PortraitFailure | null;
  // 撮影の画面を開いているか（開いている間は、展示室の操作を受けない）
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  // 開いたときに 1 回: 受け付けの有無と、前に作った絵を読む
  load: () => Promise<void>;
  // 制作を始める。撮影の画面を閉じても続く
  start: (
    costume: PublicCostume,
    photo: Blob,
    points: FacePoints,
  ) => Promise<void>;
  cancel: () => void;
  remove: () => Promise<void>;
};

// 顔の検出と合成の Worker。撮影の画面を開いたときに立て、絵が出来たら閉じる
let studio: Studio | null = null;
export function openStudio(): Studio {
  studio ??= new Studio();
  return studio;
}
function closeStudio() {
  studio?.close();
  studio = null;
}

let work: AbortController | null = null;

export const usePortraitStore = create<PortraitState>((set, get) => {
  const hang = (record: PortraitRecord, fresh: boolean) => {
    const before = get().hung;
    set({
      hung: {
        id: record.id,
        costumeId: record.costume.id,
        fresh,
        ...openPortrait(record),
      },
    });
    release(before);
  };
  return {
    enabled: false,
    hung: null,
    stage: null,
    failure: null,
    panelOpen: false,
    setPanelOpen: (panelOpen) => {
      set({ panelOpen });
      if (!panelOpen && !work) closeStudio();
    },
    load: async () => {
      const [status, records] = await Promise.all([
        fetch("/api/portraits")
          .then((r) => r.json() as Promise<{ enabled: boolean }>)
          .catch(() => ({ enabled: false })),
        portraitStore()
          .list()
          .catch(() => []),
      ]);
      set({ enabled: status.enabled });
      if (records[0] && !get().hung) hang(records[0], false);
    },
    start: async (costume, photo, points) => {
      if (work) return;
      const current = new AbortController();
      work = current;
      set({ stage: "checking", failure: null });
      try {
        const record = await commission({
          studio: openStudio(),
          costume,
          photo,
          photoPoints: points,
          onStage: (stage) => set({ stage }),
          signal: current.signal,
        });
        // 掛けるのは 1 枚。前の絵は、新しい絵を保存できてから消す。
        // 保存できない端末（プライベートブラウズなど）でも、今回の鑑賞の間は掛けておく
        const store = portraitStore();
        const old = await store.list().catch(() => []);
        await store
          .save(record)
          .then(() => Promise.all(old.map(({ id }) => store.remove(id))))
          .catch(() => {});
        hang(record, true);
      } catch (error) {
        if (!current.signal.aborted)
          set({
            failure: error instanceof CommissionError ? error.reason : "failed",
          });
      } finally {
        work = null;
        set({ stage: null });
        if (!get().panelOpen) closeStudio();
      }
    },
    cancel: () => work?.abort(),
    remove: async () => {
      const before = get().hung;
      const store = portraitStore();
      const all = await store.list();
      await Promise.all(all.map(({ id }) => store.remove(id)));
      set({ hung: null });
      release(before);
    },
  };
});
