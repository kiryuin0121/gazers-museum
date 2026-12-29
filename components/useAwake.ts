import { useEffect, useState } from "react";

// 操作が無くなってから、画面の部品を消すまでの時間（ms）
const IDLE_HIDE_MS = 3000;

// 最近、画面を操作したか。鑑賞の邪魔をしないように、しばらく操作が無ければ部品を消すのに使う
export function useAwake(): boolean {
  const [awake, setAwake] = useState(true);
  useEffect(() => {
    let timer: number | undefined;
    const wake = () => {
      setAwake(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAwake(false), IDLE_HIDE_MS);
    };
    wake();
    window.addEventListener("pointermove", wake);
    window.addEventListener("pointerdown", wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
    };
  }, []);
  return awake;
}
