// すべての作品の間の歩きを JSON で書き出す（tools/tour/plot.py が上から見た図にする）
import { makeStops, trace } from "./trace";

const stops = makeStops(1.78);
const routes = stops.flatMap((a, from) =>
  stops.flatMap((b, to) => {
    if (from === to) return [];
    const frames = trace({
      aspect: 1.78,
      from,
      moves: [{ at: 0, to }],
      seed: 1,
    });
    return [
      {
        from: a.id,
        to: b.id,
        frames: frames
          .filter((f, i) => i % 6 === 0 && !f.flipped)
          .map((f) => [f.t, f.bodyX, f.bodyZ, f.bodyYaw, f.speed]),
      },
    ];
  }),
);
console.log(JSON.stringify(routes));
