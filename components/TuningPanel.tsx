"use client";

import { Leva, useControls } from "leva";
import { useEffect } from "react";
import { type Controls, useTuningStore } from "@/lib/tuning";

// 調整用の操作パネル。確認用の表示（?debug）のときだけ読み込む
export default function TuningPanel({ hidden }: { hidden: boolean }) {
  const folders = useTuningStore((state) => state.folders);
  return (
    <>
      <Leva hidden={hidden} />
      {Object.entries(folders).map(([name, controls]) => (
        <Folder key={name} name={name} controls={controls} />
      ))}
    </>
  );
}

function Folder({ name, controls }: { name: string; controls: Controls }) {
  const change = useTuningStore((state) => state.change);
  const values = useControls(
    name,
    controls as Parameters<typeof useControls>[1],
  );
  useEffect(
    () => change(name, values as Parameters<typeof change>[1]),
    [change, name, values],
  );
  return null;
}
