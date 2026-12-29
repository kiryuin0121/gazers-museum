import type { Painting } from "@/lib/paintings";
import { costumeFiles, costumes, type PublicCostume } from "./costume";

// 記録の形の版。painting や files の形を変えたら上げる（古い絵は掛けずに、消すことだけできるようにする）
export const RECORD_VERSION = 1;

// 出来上がった来館者の絵。painting の画像の欄には files の名前が入っている
export type PortraitRecord = {
  id: string;
  version: number;
  createdAt: number;
  costume: PublicCostume;
  painting: Painting;
  files: Record<string, Blob>;
};

// 絵の保存先。読み書きはすべてここを通す。
// 会員登録を足すときは、同じ形で「サーバーに保存する」実装を作り、portraitStore() で選び分ける
export interface PortraitStore {
  // 新しい順
  list(): Promise<PortraitRecord[]>;
  save(record: PortraitRecord): Promise<void>;
  remove(id: string): Promise<void>;
}

const DATABASE = "gazers-museum";
const TABLE = "portraits";

// 見ている人の端末の中（IndexedDB）だけに保存する
class DeviceStore implements PortraitStore {
  private open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore(TABLE, { keyPath: "id" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  private async run<T>(
    mode: IDBTransactionMode,
    action: (table: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const database = await this.open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = database.transaction(TABLE, mode);
        const request = action(transaction.objectStore(TABLE));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      database.close();
    }
  }

  async list() {
    const all = await this.run<PortraitRecord[]>("readonly", (t) => t.getAll());
    return all.sort((a, b) => b.createdAt - a.createdAt);
  }

  async save(record: PortraitRecord) {
    await this.run("readwrite", (t) => t.put(record));
  }

  async remove(id: string) {
    await this.run("readwrite", (t) => t.delete(id));
  }
}

const deviceStore = new DeviceStore();
export function portraitStore(): PortraitStore {
  return deviceStore;
}

export type OpenPortrait = { painting: Painting; urls: string[] };

// 保存した画像を、展示室が読める URL に結び付ける。使い終わったら urls を手放す
export function openPortrait({
  version,
  costume,
  painting,
  files,
}: PortraitRecord): OpenPortrait {
  const layers = painting.eyeLayers;
  if (
    version !== RECORD_VERSION ||
    !layers ||
    !costumes.some(({ id }) => id === costume.id)
  )
    throw new Error("今の版では開けない絵です");
  const urls = Object.fromEntries(
    Object.entries(files).map(([name, blob]) => [
      name,
      URL.createObjectURL(blob),
    ]),
  );
  return {
    painting: {
      ...painting,
      craquelureNormal: costumeFiles(costume.id).craquelure,
      base: { ...painting.base, file: urls[painting.base.file] },
      eyeRegion: { ...painting.eyeRegion, file: urls[painting.eyeRegion.file] },
      eyeLayers: {
        ...layers,
        under: urls[layers.under],
        ratio: urls[layers.ratio],
        strong: urls[layers.strong],
        scratch: urls[layers.scratch],
        lidRatio: urls[layers.lidRatio],
        low: urls[layers.low],
        lidClosed: layers.lidClosed && urls[layers.lidClosed],
        atlas: { ...layers.atlas, file: urls[layers.atlas.file] },
      },
    },
    urls: Object.values(urls),
  };
}
