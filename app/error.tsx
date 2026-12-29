"use client";

import { useEffect } from "react";

// 最初に要る素材がやり直しても読めなかったときなど、展示室を出せないときの画面。
// これが無いと、Next.js の英語の標準の画面になる（iPhone SE2 で確認。2026-12-29）
export default function ExhibitError({ error }: { error: unknown }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="fixed inset-0 flex flex-col items-center justify-center gap-6 bg-[#05070d] px-6 text-center text-white">
      <p>
        展示室を開けませんでした。通信の状態を確かめて、もう一度読み込んでください
      </p>
      <button
        type="button"
        className="cursor-pointer border border-white/50 px-4 py-3"
        // 読み込みの控えと描画の装置も作り直すため、retry ではなくページごと読み直す
        onClick={() => window.location.reload()}
      >
        もう一度読み込む
      </button>
    </main>
  );
}
