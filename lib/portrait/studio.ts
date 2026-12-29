import { MODEL_PATH, WASM_BASE } from "@/lib/tracking/faceTracker";
import type { PhotoCondition } from "./photo";
import type { BuildResult, LookResult, StudioRequest } from "./studioWorker";

// studioWorker.ts への窓口。初めて使うときに Worker を立て、使い終わったら閉じる
type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export class Studio {
  private worker: Worker;
  private calls = 0;
  private closed = false;
  private pending = new Map<number, Pending>();
  readonly ready: Promise<unknown>;

  constructor() {
    this.worker = new Worker(new URL("./studioWorker.ts", import.meta.url), {
      type: "module",
    });
    this.worker.onmessage = ({ data }) => {
      const waiting = this.pending.get(data.call);
      this.pending.delete(data.call);
      if (data.error) waiting?.reject(new Error(data.error));
      else waiting?.resolve(data.result);
    };
    this.worker.onerror = (event) => {
      for (const { reject } of this.pending.values())
        reject(new Error(event.message || "制作の準備ができませんでした"));
      this.pending.clear();
    };
    this.ready = this.ask(
      { type: "init", wasmBase: WASM_BASE, modelPath: MODEL_PATH },
      [],
    );
    // 待つ人がいない間に失敗しても、エラーの記録だけにする（待つ側では失敗として届く）
    this.ready.catch(() => {});
  }

  private ask(
    request: StudioRequest,
    transfer: Transferable[],
  ): Promise<unknown> {
    // 閉じた Worker からは返事が来ないので、待たずに失敗させる
    if (this.closed) return Promise.reject(new Error("制作を終えました"));
    const call = this.calls++;
    return new Promise((resolve, reject) => {
      this.pending.set(call, { resolve, reject });
      this.worker.postMessage({ call, request }, transfer);
    });
  }

  async look(
    image: ImageBitmap,
    condition: PhotoCondition,
  ): Promise<LookResult> {
    await this.ready;
    return (await this.ask({ type: "look", image, condition }, [
      image,
    ])) as LookResult;
  }

  async build(input: Omit<Extract<StudioRequest, { type: "build" }>, "type">) {
    await this.ready;
    const { base, mask, cracks, head } = input;
    return (await this.ask({ type: "build", ...input }, [
      base,
      mask,
      cracks,
      head,
    ])) as BuildResult;
  }

  close() {
    this.closed = true;
    this.worker.terminate();
    for (const { reject } of this.pending.values())
      reject(new Error("制作を終えました"));
    this.pending.clear();
  }
}
