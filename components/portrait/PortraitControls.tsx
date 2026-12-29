"use client";

import { useEffect, useRef, useState } from "react";
import { VISITOR_FRAME_ID } from "@/lib/galleryRoom";
import { useTourStore } from "@/lib/tour/runtime";
import { useExhibitStore } from "@/stores/exhibit";
import { usePortraitStore } from "@/stores/portrait";
import { useAwake } from "../useAwake";
import { FAILURES, STAGES, TROUBLES } from "./messages";
import PortraitPanel from "./PortraitPanel";

const button =
  "min-h-11 cursor-pointer border border-white/50 bg-[#10131c] px-4 py-2 text-white";

// 来館者の肖像の操作。肖像を描く・見に行くボタンは、どの絵の前でも出し、押すと額縁の前へ歩いて行く。
// 描き直す・消すは、額縁の前だけ。制作の進み具合は、ほかの絵の前でも小さく出す。
// 見た目は仮（後でユーザーが作る）
export default function PortraitControls({ hidden }: { hidden: boolean }) {
  const ready = useExhibitStore((state) => state.ready);
  const entered = useExhibitStore((state) => state.entered);
  const walking = useTourStore((state) => state.walking);
  const here =
    useTourStore((state) => state.stopId === VISITOR_FRAME_ID) && !walking;
  const request = useTourStore((state) => state.request);
  const awake = useAwake();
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
  // 失敗の理由は、次に歩き出すまで見せる
  useEffect(() => {
    if (walking) clearFailure();
  }, [walking, clearFailure]);

  if (hidden || !entered) return null;
  if (panelOpen) return <PortraitPanel />;

  const note = stage
    ? STAGES[stage]
    : failure
      ? FAILURES[failure]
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
      {!here && !walking && !stage && (hung || enabled) && (
        // 矢印と同じく、しばらく操作が無ければ消す
        <button
          type="button"
          className={`${button} transition-opacity duration-700 focus-visible:opacity-100 ${
            awake ? "pointer-events-auto opacity-100" : "opacity-0"
          }`}
          onClick={() => {
            // 頼む画面は歩いている間に開き、着くのを待たせない
            request(VISITOR_FRAME_ID);
            if (!hung) setPanelOpen(true);
          }}
        >
          {hung ? "あなたの肖像を見に行く" : "あなたの肖像を描く"}
        </button>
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
