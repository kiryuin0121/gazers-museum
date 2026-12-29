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
// saved: 端末に保存できたか
type Hung = OpenPortrait & {
  id: string;
  costumeId: string;
  fresh: boolean;
  saved: boolean;
};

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
  clearFailure: () => void;
  // 来館者の絵の問題（unreadable: 端末に残っている絵を開けない、unshown: 掛けるときに画像を読めなかった、
  // unsaved: 端末に保存できなかった、undeleted: 消せなかった）
  trouble: "unreadable" | "unshown" | "unsaved" | "undeleted" | null;
  // 掛けた絵の画像か、表面の素材（通信で読む）を読めなかった。下描きの絵に戻す。端末の絵は消さない
  giveUp: () => void;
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
  if (studio) return studio;
  const opened = new Studio();
  studio = opened;
  // 準備に失敗したら捨てて、次に使うときに立て直す
  opened.ready.catch(() => {
    opened.close();
    if (studio === opened) studio = null;
  });
  return opened;
}
function closeStudio() {
  studio?.close();
  studio = null;
}

let work: AbortController | null = null;

export const usePortraitStore = create<PortraitState>((set, get) => {
  const hang = (record: PortraitRecord, fresh: boolean, saved = true) => {
    const before = get().hung;
    set({
      trouble: saved ? null : "unsaved",
      hung: {
        id: record.id,
        costumeId: record.costume.id,
        fresh,
        saved,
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
    clearFailure: () => set({ failure: null }),
    trouble: null,
    giveUp: () => {
      const before = get().hung;
      if (!before) return;
      // 保存できていない絵は、読み込み直しても出ないので、描き直しを勧める
      set(
        before.saved
          ? { hung: null, trouble: "unshown" }
          : { hung: null, trouble: null, failure: "failed" },
      );
      release(before);
    },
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
      if (!records[0] || get().hung) return;
      try {
        hang(records[0], false);
      } catch {
        set({ trouble: "unreadable" });
      }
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
        current.signal.throwIfAborted();
        const saved = await store.save(record).then(
          () => true,
          () => false,
        );
        if (saved)
          await Promise.all(old.map(({ id }) => store.remove(id))).catch(
            () => {},
          );
        hang(record, true, saved);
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
    cancel: () => {
      work?.abort();
      // 合成の途中なら、そこで止める
      if (!get().panelOpen) closeStudio();
    },
    remove: async () => {
      // 額縁からは必ず外す。端末から消すのはその後（保存できない端末では、もともと残っていない）
      const { hung } = get();
      set({ hung: null, trouble: null });
      release(hung);
      const store = portraitStore();
      try {
        const all = await store.list();
        await Promise.all(all.map(({ id }) => store.remove(id)));
      } catch {
        if (!hung || hung.saved) set({ trouble: "undeleted" });
      }
    },
  };
});
