"use client";

import dynamic from "next/dynamic";
import { useSyncExternalStore } from "react";
import LoadingScreen from "@/components/LoadingScreen";

// ssr: false は Client Component の中でしか使えない
const Scene = dynamic(() => import("./Scene"), { ssr: false });

// 準備中の画面は、展示室のコード（約 2MB）が届く前から見せる。?clean（撮影用）では出さない
const isClean = () => new URLSearchParams(window.location.search).has("clean");

export default function SceneLoader() {
  const clean = useSyncExternalStore(
    () => () => {},
    isClean,
    () => false,
  );
  return (
    <>
      <Scene />
      {!clean && <LoadingScreen />}
    </>
  );
}
