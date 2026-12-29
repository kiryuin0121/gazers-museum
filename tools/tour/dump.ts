// 一周の「次へ」「戻る」の歩きを JSON で書き出す（tools/tour/plot.py が上から見た図にする）。
// 使い方: bun tools/tour/dump.ts [種の数]
import { makeSights, makeStops, trace } from "./trace";

const seeds = Number(process.argv[2] ?? 2);
const stops = makeStops(1.78);
const routes = [1, -1].flatMap((step) =>
  stops.flatMap((a, from) =>
    Array.from({ length: seeds }, (_, i) => {
      const to = (from + step + stops.length) % stops.length;
      const frames = trace({
        aspect: 1.78,
        from,
        moves: [{ at: 0, step: step as 1 | -1 }],
        seed: i + 1,
      });
      return {
        from: a.id,
        to: stops[to].id,
        seed: i + 1,
        step,
        turned: frames.some((f) => f.turned),
        // 部屋が回っても途切れない座標
        frames: frames
          .filter((_, k) => k % 6 === 0)
          .map((f) => [
            f.t,
            f.x,
            f.z,
            f.yaw,
            f.speed,
            f.pitch,
            f.noticed ? stops[f.goal].id : null,
          ]),
      };
    }),
  ),
);
console.log(
  JSON.stringify({
    routes,
    sights: makeSights().map((s) => [s.id, s.center.x, s.center.z, s.facing]),
  }),
);
