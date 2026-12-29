// 1 つの歩きを、0.5 秒ごとに書き出す。
// 使い方: bun tools/tour/show.ts <始めの番号> <操作...>  操作: 0:to3（0 秒で作品 3 へ）、6.4:-1（6.4 秒で戻る）
import { trace } from "./trace";

const [from, ...list] = process.argv.slice(2);
const deg = (r: number) => ((r * 180) / Math.PI).toFixed(0);
const frames = trace({
  aspect: 1.78,
  from: Number(from),
  seed: 1,
  moves: list.map((text) => {
    const [at, what] = text.split(":");
    return what.startsWith("to")
      ? { at: Number(at), to: Number(what.slice(2)) }
      : { at: Number(at), step: Number(what) > 0 ? 1 : -1 };
  }),
});
for (let i = 0; i < frames.length; i += 30) {
  const f = frames[i];
  const p = frames[Math.max(0, i - 1)];
  console.log(
    `${f.t.toFixed(1)} 秒 位置 (${f.bodyX.toFixed(0)}, ${f.bodyZ.toFixed(0)}) 速さ ${f.speed.toFixed(0)} 進む向き ${deg(Math.atan2(f.vx, f.vz))} 頭 ${deg(f.bodyYaw)} 回る速さ ${deg((f.bodyYaw - p.bodyYaw) * 60)}`,
  );
}
