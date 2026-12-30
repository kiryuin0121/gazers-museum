import { createContext, useContext, useLayoutEffect } from "react";
import type { MeshStandardNodeMaterial } from "three/webgpu";

// 部屋ごと回す隣の展示室では、環境の映り込みも一緒に回す。後から読む物の材質も漏れないように、
// 材質を作った側が、描く前に部屋へ渡す（部屋の側で集めるだけだと、後から載った額縁の金の照りが、回した瞬間に変わる）
type Adopt = (material: MeshStandardNodeMaterial) => () => void;

export const RoomEnvironment = createContext<Adopt | null>(null);

// JSX で書いた材質の ref に渡す
export const useAdoptMaterial = () => useContext(RoomEnvironment) ?? undefined;

// 材質を、今いる部屋の環境に入れる（回さない部屋では何もしない）
export function useRoomEnvironment(materials: MeshStandardNodeMaterial[]) {
  const adopt = useContext(RoomEnvironment);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 配列は毎回新しいので、中身で比べる
  useLayoutEffect(() => {
    if (!adopt) return;
    const leave = materials.map(adopt);
    return () => {
      for (const done of leave) done();
    };
  }, [adopt, ...materials]);
}
