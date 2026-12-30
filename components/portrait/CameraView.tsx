"use client";

import { useEffect, useRef, useState } from "react";
import {
  type CapturedPhoto,
  capture,
  videoSource,
} from "@/lib/portrait/capture";
import type { PhotoIssue } from "@/lib/portrait/photo";
import { openStudio } from "@/stores/portrait";
import { CAMERA_ISSUES } from "./messages";

// 条件がそろったまま、この時間がたったら撮る（ms）
const HOLD_MS = 1000;
// 途中で 1、2 コマだけ条件を外れても（まばたきなど）、待ち直さない（ms）
const SLIP_MS = 400;
// 案内の条件がこの時間そろわなければ、描ける写真ならそのまま撮る（ms）
const PATIENCE_MS = 6000;
// 1 コマ調べてから、次を調べるまで（ms）
const INTERVAL_MS = 120;

// カメラの映像と輪郭のガイド。条件がそろうと自動で撮る。待たずに、自分で撮ることもできる
export default function CameraView({
  onCapture,
  onFail,
}: {
  onCapture: (captured: CapturedPhoto) => void;
  // カメラか、顔の検出（prepared = false）を使えなかった
  onFail: (prepared: boolean) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [issue, setIssue] = useState<PhotoIssue | "preparing" | null>(
    "preparing",
  );
  // 「撮る」を押したか（次の 1 コマで撮る）
  const shutter = useRef(false);
  const callbacks = useRef({ onCapture, onFail });
  callbacks.current = { onCapture, onFail };

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    let prepared = true;
    const run = async () => {
      const element = video.current;
      if (!element) return;
      const studio = openStudio();
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: "user",
          width: { ideal: 1920 },
          height: { ideal: 1440 },
        },
        audio: false,
      });
      if (stopped) return;
      element.srcObject = stream;
      await element.play();
      await studio.ready.catch((error) => {
        prepared = false;
        throw error;
      });
      let started = performance.now();
      let since = 0;
      let good = 0;
      while (!stopped) {
        // 別のタブを見ている間は撮らない。戻ってきたら、待ち直す
        if (document.hidden) {
          since = 0;
          started = performance.now();
          await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
          continue;
        }
        const pressed = shutter.current;
        const patient = performance.now() - started < PATIENCE_MS;
        const result = await capture(
          studio,
          videoSource(element),
          pressed || !patient ? "accept" : "guide",
        );
        if (stopped) return;
        if (document.hidden) continue;
        setIssue(result.issue);
        const now = performance.now();
        if (pressed) shutter.current = false;
        if (result.issue === null) {
          good = now;
          if (since === 0) since = now;
          if (pressed || now - since > HOLD_MS) {
            stopped = true;
            callbacks.current.onCapture(result.captured);
            return;
          }
        } else if (now - good > SLIP_MS) since = 0;
        await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
      }
    };
    run()
      .catch(() => {
        if (!stopped) callbacks.current.onFail(prepared);
      })
      .finally(() => {
        // 途中で閉じたとき・撮り終えたときに、カメラを必ず止める
        if (stopped)
          for (const track of stream?.getTracks() ?? []) track.stop();
      });
    return () => {
      stopped = true;
      for (const track of stream?.getTracks() ?? []) track.stop();
    };
  }, []);

  return (
    <>
      <div className="relative aspect-[4/5] w-full overflow-hidden bg-black">
        {/* 鏡と同じ向きに見せる（送る写真は反転しない） */}
        <video
          ref={video}
          muted
          playsInline
          className="h-full w-full -scale-x-100 object-cover"
        />
        <svg
          viewBox="0 0 400 500"
          className="pointer-events-none absolute inset-0 h-full w-full"
          aria-hidden="true"
        >
          <ellipse
            cx="200"
            cy="235"
            rx="118"
            ry="160"
            fill="none"
            stroke="white"
            strokeWidth={issue === null ? 4 : 1.5}
            strokeOpacity={issue === null ? 1 : 0.6}
          />
        </svg>
      </div>
      <p className="text-sm" aria-live="polite">
        {issue === "preparing"
          ? "カメラを準備しています"
          : issue === null
            ? "そのまま動かないでください"
            : CAMERA_ISSUES[issue]}
      </p>
      <button
        type="button"
        disabled={issue === "preparing"}
        onClick={() => {
          shutter.current = true;
        }}
        className="min-h-11 cursor-pointer border border-white/50 px-4 py-3 disabled:cursor-default disabled:opacity-40"
      >
        撮る
      </button>
    </>
  );
}
