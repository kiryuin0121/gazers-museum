"use client";

import { useEffect, useRef, useState } from "react";
import bgm from "@/data/bgm.json";
import { setFootstepsEnabled } from "@/lib/footsteps";
import { useExhibitStore } from "@/stores/exhibit";

// BGM: ムソルグスキーのプロムナードから始まる 7 曲を重ねてつないだ 1 本の音声（tools/audio/build_bgm.py、docs/credits.md）。
// 最後まで鳴ったら頭へは戻らず、曲中の休み（bgm.loopStart 秒）へ折り返す
const BGM_URL = "/audio/bgm-loop.mp3";
const VOLUME = 0.9;
const FADE_IN_S = 3;
// 音を消したかどうかを、次に来たときも覚えておく（使えない環境では毎回鳴らす）
const MUTED_KEY = "gazers-museum:bgm-muted";

function readMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTED_KEY) === "1";
  } catch {
    return false;
  }
}

function writeMuted(muted: boolean) {
  try {
    window.localStorage.setItem(MUTED_KEY, muted ? "1" : "0");
  } catch {
    // 保存できなくても、今回の表示では切り替わる
  }
}

export default function BgmPlayer({ hideButton }: { hideButton: boolean }) {
  const entered = useExhibitStore((state) => state.entered);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    setMuted(readMuted());
  }, []);

  // 入場したら（操作方法を選んだ直後。ユーザーの操作の直後なので）鳴らし始め、音量をゆっくり上げる
  useEffect(() => {
    const audio = audioRef.current;
    if (!entered || !audio || muted) return;
    audio.volume = 0;
    let frame = 0;
    let cancelled = false;
    // 読み込みに時間がかかっても音量を上げる時間が残るよう、鳴り始めてから数える
    let start = 0;
    const fade = (now: number) => {
      const t = Math.min(Math.max((now - start) / 1000 / FADE_IN_S, 0), 1);
      audio.volume = VOLUME * t;
      if (t < 1) frame = requestAnimationFrame(fade);
    };
    audio
      .play()
      .then(() => {
        if (cancelled) return;
        setPlaying(true);
        start = performance.now();
        frame = requestAnimationFrame(fade);
      })
      .catch(() => {
        if (!cancelled) setPlaying(false);
      });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [entered, muted]);

  // 足音も同じボタンで消す
  useEffect(() => {
    setFootstepsEnabled(entered && !muted);
    return () => setFootstepsEnabled(false);
  }, [entered, muted]);

  const handleEnded = () => {
    const audio = audioRef.current;
    if (!audio || muted) return;
    audio.currentTime = bgm.loopStart;
    audio.play().catch(() => setPlaying(false));
  };

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    const next = !muted;
    setMuted(next);
    writeMuted(next);
    if (next) {
      audio.pause();
      setPlaying(false);
    }
  };

  return (
    <>
      {/* biome-ignore lint/a11y/useMediaCaption: 歌詞の無い器楽曲の BGM */}
      <audio
        ref={audioRef}
        src={BGM_URL}
        preload="none"
        onEnded={handleEnded}
        onError={() => setPlaying(false)}
      />
      {entered && !hideButton && (
        <button
          type="button"
          onClick={toggle}
          aria-label={muted ? "音を出す" : "音を消す"}
          className="min-h-11 px-1 text-left text-white/50 text-xs hover:text-white/75 lg:min-h-0 lg:text-[10px] lg:text-white/40 lg:tracking-[0.2em]"
        >
          {muted || !playing ? "♪ 音 オフ" : "♪ 音 オン"}
        </button>
      )}
    </>
  );
}
