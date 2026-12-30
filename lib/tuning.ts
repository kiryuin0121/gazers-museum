import { useEffect, useMemo } from "react";
import { create } from "zustand";

// 調整できる値。普段は決めた値をそのまま使い、確認用の表示（?debug）のときだけ、
// 操作パネル（components/TuningPanel.tsx。leva を読み込む）で変えられる
export type Control = {
  label: string;
  value: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  options?: Record<string, string>;
};
export type Controls = Record<string, Control>;

type Widen<T> = T extends number
  ? number
  : T extends boolean
    ? boolean
    : string;
type Values<C extends Controls> = { [K in keyof C]: Widen<C[K]["value"]> };
type AnyValues = Record<string, Control["value"]>;

export const useTuningStore = create<{
  folders: Record<string, Controls>;
  // 操作パネルで変えた値（パネルが無ければ空）
  values: Record<string, AnyValues>;
  register: (folder: string, controls: Controls) => void;
  change: (folder: string, values: AnyValues) => void;
}>((set) => ({
  folders: {},
  values: {},
  register: (folder, controls) =>
    set((state) =>
      state.folders[folder]
        ? state
        : { folders: { ...state.folders, [folder]: controls } },
    ),
  change: (folder, values) =>
    set((state) => ({ values: { ...state.values, [folder]: values } })),
}));

// controls は、描画のたびに作り直さない物を渡す
export function useTuning<C extends Controls>(
  folder: string,
  controls: C,
): Values<C> {
  const register = useTuningStore((state) => state.register);
  const changed = useTuningStore((state) => state.values[folder]);
  useEffect(() => register(folder, controls), [register, folder, controls]);
  return useMemo(
    () =>
      (changed ??
        Object.fromEntries(
          Object.entries(controls).map(([key, { value }]) => [key, value]),
        )) as Values<C>,
    [changed, controls],
  );
}
