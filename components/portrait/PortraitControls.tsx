"use client";

import { useEffect, useRef, useState } from "react";
import { VISITOR_FRAME_ID } from "@/lib/galleryRoom";
import { useTourStore } from "@/lib/tour/runtime";
import { useExhibitStore } from "@/stores/exhibit";
import { usePortraitStore } from "@/stores/portrait";
import { FAILURES, STAGES, TROUBLES } from "./messages";
import PortraitPanel from "./PortraitPanel";

const button =
  "min-h-11 cursor-pointer border border-white/50 bg-[#10131c] px-4 py-2 text-white";

// 来館者の肖像の操作。額縁の前に立ったときに出す。制作の進み具合は、ほかの絵の前でも小さく出す。
// 見た目は仮（後でユーザーが作る）
export default function PortraitControls({ hidden }: { hidden: boolean }) {
  const ready = useExhibitStore((state) => state.ready);
  const entered = useExhibitStore((state) => state.entered);
  const here = useTourStore(
    (state) => state.stopId === VISITOR_FRAME_ID && !state.walking,
  );
  const { enabled, hung, stage, failure, panelOpen, setPanelOpen } =
    usePortraitStore();
  const { load, cancel, remove, trouble, clearFailure } = usePortraitStore();
  // 出来た絵を、まだ見に行っていない
  const [unseen, setUnseen] = useState(false);

  useEffect(() => {
    if (ready) void load();
  }, [ready, load]);
  const freshId = hung?.fresh ? hung.id : null;
  const wasHere = useRef(here);
  useEffect(() => {
    wasHere.current = here;
    if (here) setUnseen(false);
  }, [here]);
  useEffect(() => {
    if (freshId && !wasHere.current) setUnseen(true);
  }, [freshId]);
  // 失敗の理由を額縁の前で見せたら、離れるときに消す
  const told = useRef(false);
  useEffect(() => {
    if (here) told.current = failure !== null;
    else if (told.current) {
      told.current = false;
      clearFailure();
    }
  }, [here, failure, clearFailure]);

  if (hidden || !entered) return null;
  if (panelOpen) return <PortraitPanel />;

  const note = stage
    ? STAGES[stage]
    : failure && here
      ? FAILURES[failure]
      : failure
        ? "肖像を描けませんでした。理由は額縁の前で見られます"
        : unseen && !here
          ? "肖像が出来ました"
          : trouble && here
            ? TROUBLES[trouble]
            : null;

  return (
    <div
      className="pointer-events-none fixed inset-x-0 z-20 flex flex-col items-center gap-3 px-4 text-center text-sm text-white"
      style={{ bottom: "calc(env(safe-area-inset-bottom) + 3.5rem)" }}
    >
      {note && (
        <p className="bg-[#10131c] px-3 py-2" aria-live="polite">
          {note}
        </p>
      )}
      {here && (
        <div className="pointer-events-auto flex gap-3">
          {stage ? (
            <button type="button" className={button} onClick={cancel}>
              制作をやめる
            </button>
          ) : (
            <>
              {enabled && (
                <button
                  type="button"
                  className={button}
                  onClick={() => setPanelOpen(true)}
                >
                  {hung ? "描き直す" : "あなたの肖像を描く"}
                </button>
              )}
              {(hung || trouble) && (
                <button
                  type="button"
                  className={button}
                  onClick={() => void remove()}
                >
                  絵を外して消す
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
