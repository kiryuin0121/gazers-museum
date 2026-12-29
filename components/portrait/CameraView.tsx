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
const HOLD_MS = 1200;
// 1 コマ調べてから、次を調べるまで（ms）
const INTERVAL_MS = 120;

// カメラの映像と輪郭のガイド。条件がそろうと自動で撮る
export default function CameraView({
  onCapture,
  onFail,
}: {
  onCapture: (captured: CapturedPhoto) => void;
  // カメラを使えなかった
  onFail: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [issue, setIssue] = useState<PhotoIssue | "preparing" | null>(
    "preparing",
  );
  const callbacks = useRef({ onCapture, onFail });
  callbacks.current = { onCapture, onFail };

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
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
      await studio.ready;
      let since = 0;
      while (!stopped) {
        const result = await capture(studio, videoSource(element));
        if (stopped) return;
        setIssue(result.issue);
        const now = performance.now();
        if (result.issue) since = 0;
        else if (since === 0) since = now;
        else if (now - since > HOLD_MS) {
          stopped = true;
          callbacks.current.onCapture(result.captured);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
      }
    };
    run()
      .catch(() => {
        if (!stopped) callbacks.current.onFail();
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
    </>
  );
}
