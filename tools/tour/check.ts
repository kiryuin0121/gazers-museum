// すべての作品の間の歩きを検査する。使い方: bun tools/tour/check.ts [--list] [--aspect=1.78]
// 画面の比、歩き出す位置と頭の向き、毎回の揺らぎ、途中の「次へ」「戻る」を変えて、
// ふらつき（頭の向きの行きつ戻りつ）、道筋の蛇行、速さのむら、横歩き、壁や敷居への近さ、つなぎ目の跳びを調べる
import {
  BACK_WALL_Z,
  DOORWAY,
  ROOM,
  WALL_THICKNESS_CM,
} from "@/lib/galleryRoom";
import {
  FAR_SILL_Z,
  NEAR_SILL_Z,
  NEXT_ROOM,
  NEXT_ROOM_START_Z,
} from "@/lib/nextRoom";
import { wrapAngle } from "@/lib/tour/motion";
import { FPS, type Frame, type Move, makeStops, trace } from "./trace";

const DEG = 180 / Math.PI;
// まっすぐ向かう歩きの、頭の回る向きの入れ替わりの上限
const DIRECT_TURNS = 1;
const ASPECTS = [0.46, 1.33, 1.78, 2.4];
const LIMIT = {
  // 頭の回る向きの入れ替わり（右 → 左で 1 回）。途中の絵を見て、行く先へ向き直る分だけある
  turns: 3,
  // 始めの向きから回ってよい角度（度）。一回転しない
  spin: 295,
  // 着くまでの時間（秒）
  seconds: 20,
  // 道筋の曲がる向きの入れ替わり
  bends: 3,
  // 普段の速さで、進む向きから外れてよい角度（度）。途中の絵を見ていないとき
  strafe: 80,
  rate: 85,
  // 途中で行き先を変えたとき
  rateChanged: 110,
  speed: 115,
  // 体の中心から壁と、敷居の柱まで（cm）
  wall: 45,
  jamb: 35,
  // 1 フレームでの速度の変わり方（cm/s²）と、回る速さの変わり方（度/s²）
  accel: 190,
  yawAccel: 330,
  yawAccelChanged: 450,
  // 残り 200cm からの、行く先の絵の、見ている向きからのずれ（度）
  aside: 40,
  // 曲がるときの横向きの加速（cm/s²）
  lateral: 115,
};

// 向きの入れ替わりの回数。rates は 1 フレームごとの回る速さ（度/s）で、swing（度）より小さい振れは数えない
function reversals(rates: number[], swing: number): number {
  let count = -1;
  let side = 0;
  let angle = 0;
  // 今の側へ一番進んだ所
  let far = 0;
  for (const rate of rates) {
    angle += rate / FPS;
    if (side === 0 ? Math.abs(angle) > swing : (far - angle) * side > swing) {
      side = side === 0 ? Math.sign(angle) : -side;
      far = angle;
      count++;
    } else if (side !== 0) far = side * Math.max(side * far, side * angle);
  }
  return Math.max(0, count);
}

type Report = { problems: string[]; numbers: Record<string, number> };

export function inspect(
  frames: Frame[],
  aspect: number,
  // 途中で行き先を変えていない（ふらつきと蛇行は、このときだけ数える）
  single: boolean,
  // 用があって、まっすぐ向かう歩きか
  direct = false,
): Report {
  const stops = makeStops(aspect);
  const halfFov = Math.atan(Math.tan(27.5 / DEG) * aspect) * DEG;
  const problems: string[] = [];
  const rates: number[] = [];
  const curvature: number[] = [];
  // 最後に途中の絵を見ていた時刻
  let looked = -9;
  const n = {
    turns: 0,
    spin: 0,
    seconds: frames[frames.length - 1].t,
    bends: 0,
    strafe: 0,
    rate: 0,
    speed: 0,
    wall: 1e9,
    jamb: 1e9,
    accel: 0,
    yawAccel: 0,
    aside: 0,
    lateral: 0,
  };
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1];
    const b = frames[i];
    if (b.flipped) {
      // 部屋を回したときに、敷居が画面に入っていないか
      for (const f of [a]) {
        const sills =
          f.bodyZ > NEAR_SILL_Z ? [NEAR_SILL_Z, FAR_SILL_Z] : [NEAR_SILL_Z];
        for (const z of sills)
          for (const side of [-1, 0, 1]) {
            const to = Math.atan2(
              (side * DOORWAY.width) / 2 - f.bodyX,
              z - f.bodyZ,
            );
            if (Math.abs(wrapAngle(to - f.bodyYaw)) * DEG < halfFov)
              problems.push(
                `敷居が見えているときに部屋が回った（${b.t.toFixed(2)} 秒）`,
              );
          }
      }
      continue;
    }
    if (b.looking) looked = b.t;
    n.spin = Math.max(n.spin, Math.abs(b.yaw - frames[0].yaw) * DEG);
    const rate = wrapAngle(b.bodyYaw - a.bodyYaw) * FPS * DEG;
    if (rates.length > 0)
      n.yawAccel = Math.max(
        n.yawAccel,
        Math.abs(rate - rates[rates.length - 1]) * FPS,
      );
    rates.push(rate);
    n.rate = Math.max(n.rate, Math.abs(rate));
    n.speed = Math.max(n.speed, b.speed);
    n.accel = Math.max(n.accel, Math.hypot(b.vx - a.vx, b.vz - a.vz) * FPS);
    // 実際に動いた距離と、速さの食い違い（位置の跳び）
    const moved = Math.hypot(b.bodyX - a.bodyX, b.bodyZ - a.bodyZ) * FPS;
    if (Math.abs(moved - b.speed) > 8)
      problems.push(
        `位置が跳んだ（${b.t.toFixed(2)} 秒、${moved.toFixed(0)} と ${b.speed.toFixed(0)} cm/s）`,
      );
    if (b.speed > 15) {
      const heading = Math.atan2(b.vx, b.vz);
      if (b.speed > 65 && b.t - looked > 1)
        n.strafe = Math.max(
          n.strafe,
          Math.abs(wrapAngle(heading - b.bodyYaw)) * DEG,
        );
      if (a.speed > 15) {
        const turn = wrapAngle(heading - Math.atan2(a.vx, a.vz)) * FPS;
        curvature.push(turn * DEG);
        n.lateral = Math.max(n.lateral, Math.abs(turn) * b.speed);
      }
    }
    // 近づいているときに、行く先の絵を見ているか（隣の部屋が回っている間は比べない）
    const goal = stops[b.goal];
    if (!b.turned || goal.perimeter !== null) {
      const [gx, , gz] = goal.frame.center;
      const left = Math.hypot(
        gx + Math.sin(goal.frame.yaw) * goal.viewingDistance - b.x,
        gz + Math.cos(goal.frame.yaw) * goal.viewingDistance - b.z,
      );
      if (left < 200 && b.t - looked > 1.8)
        n.aside = Math.max(
          n.aside,
          Math.abs(wrapAngle(Math.atan2(gx - b.x, gz - b.z) - b.yaw)) * DEG,
        );
    }
    // 壁と敷居の柱
    const { bodyX: x, bodyZ: z } = b;
    const inside = z > NEXT_ROOM_START_Z;
    const thickness = WALL_THICKNESS_CM / 2;
    if (Math.abs(z - NEAR_SILL_Z) < thickness + 20)
      n.jamb = Math.min(
        n.jamb,
        Math.hypot(
          DOORWAY.width / 2 - Math.abs(x),
          Math.max(0, Math.abs(z - NEAR_SILL_Z) - thickness),
        ),
      );
    else {
      const width = inside ? NEXT_ROOM.width : ROOM.width;
      // 隣の部屋の奥の壁には、敷居の開口がある。開口の前では、柱の角までを測る
      const far = NEXT_ROOM_START_Z + NEXT_ROOM.depth - z;
      const back = !inside
        ? z - BACK_WALL_Z
        : Math.hypot(Math.max(0, DOORWAY.width / 2 - Math.abs(x)), far);
      n.wall = Math.min(n.wall, width / 2 - Math.abs(x), back);
      if (Math.abs(x) > DOORWAY.width / 2)
        n.wall = Math.min(n.wall, Math.abs(z - NEAR_SILL_Z) - thickness);
    }
  }
  // 着いた所が、立つ人の視点の始めの位置・向きとちょうど同じか
  const last = frames[frames.length - 1];
  const stop = stops[last.goal];
  const { center, yaw } = stop.frame;
  const gap = Math.hypot(
    last.bodyX - center[0] - Math.sin(yaw) * stop.viewingDistance,
    last.bodyZ - center[2] - Math.cos(yaw) * stop.viewingDistance,
  );
  const off =
    Math.abs(
      wrapAngle(last.yaw + (last.turned ? Math.PI : 0) - yaw - Math.PI),
    ) * DEG;
  if (gap > 0.05 || (off > 0.05 && Math.abs(off - 180) > 0.05))
    problems.push(
      `着いた所がずれている（${gap.toFixed(2)} cm、${off.toFixed(2)} 度）`,
    );
  n.turns = reversals(rates, 8);
  n.bends = reversals(curvature, 12);
  const over = (
    key:
      | "strafe"
      | "spin"
      | "seconds"
      | "rate"
      | "speed"
      | "accel"
      | "yawAccel"
      | "aside"
      | "lateral",
  ) => {
    if (n[key] > LIMIT[key])
      problems.push(`${key} ${n[key].toFixed(0)} > ${LIMIT[key]}`);
  };
  over("speed");
  over("accel");
  if (single) {
    over("strafe");
    over("spin");
    over("seconds");
    // 迷いなく一直線に向かう歩きになっていないか
    if (looked < 0 && !direct) problems.push("途中で何にも目を向けない");
    if (direct && n.turns > DIRECT_TURNS)
      problems.push(`まっすぐ向かう頭がふらつく（反転 ${n.turns} 回）`);
    over("aside");
    over("lateral");
    over("rate");
    over("yawAccel");
    if (n.turns > LIMIT.turns)
      problems.push(`頭の向きがふらつく（反転 ${n.turns} 回）`);
    // 敷居をくぐるときは、部屋に入ってから絵の方へ曲がる分だけ多い
    if (n.bends > LIMIT.bends + (n.jamb < 1e8 ? 1 : 0))
      problems.push(`道筋が蛇行する（${n.bends}）`);
  }
  if (!single && n.rate > LIMIT.rateChanged)
    problems.push(`rate ${n.rate.toFixed(0)}`);
  if (!single && n.yawAccel > LIMIT.yawAccelChanged)
    problems.push(`yawAccel ${n.yawAccel.toFixed(0)}`);
  if (n.wall < LIMIT.wall) problems.push(`壁まで ${n.wall.toFixed(0)} cm`);
  if (n.jamb < LIMIT.jamb)
    problems.push(`敷居の柱まで ${n.jamb.toFixed(0)} cm`);
  return { problems, numbers: n };
}

// 画面の比ごとに分けて流せる: bun tools/tour/check.ts --aspect=1.78
const only = process.argv.find((a) => a.startsWith("--aspect="))?.slice(9);
if (process.argv[1]?.replace(/\\/g, "/").endsWith("tour/check.ts")) {
  const ids = makeStops(1.78).map((s) => s.id);
  const list = process.argv.includes("--list");
  let count = 0;
  const failures = new Map<string, { times: number; example: string }>();
  const worst: Record<string, [number, string]> = {};
  const run = (
    label: string,
    group: string,
    options: Parameters<typeof trace>[0],
    single: boolean,
  ) => {
    count++;
    const frames = trace(options);
    const { problems, numbers } = inspect(
      frames,
      options.aspect,
      single,
      options.moves.some((m) => m.direct),
    );
    if (frames.length >= 60 * FPS) problems.push("着かない");
    for (const [key, value] of Object.entries(numbers)) {
      if (!single && (key === "turns" || key === "bends" || key === "strafe"))
        continue;
      const small = key === "wall" || key === "jamb";
      const now = worst[key];
      if (!now || (small ? value < now[0] : value > now[0]))
        worst[key] = [value, label];
    }
    for (const problem of new Set(
      problems.map((p) => p.replace(/（.*$/, "").replace(/[\d.]+/g, "#")),
    )) {
      const key = `${group} ${problem}`;
      const found = failures.get(key);
      if (found) found.times++;
      else
        failures.set(key, {
          times: 1,
          example: `${label}: ${problems.find((p) => p.replace(/（.*$/, "").replace(/[\d.]+/g, "#") === problem)}`,
        });
    }
    return frames;
  };
  // 立っていた所: 近寄った所、眺めていた所、寄っている途中、頭を左右に回している、横へずれている
  const starts = [
    {},
    { distance: 200 },
    { distance: 150, approaching: 45 },
    { headDeg: 20 },
    { headDeg: -20 },
    { side: 12, headDeg: 8 },
  ];
  for (const aspect of only ? [Number(only)] : ASPECTS)
    for (let from = 0; from < ids.length; from++) {
      // どの作品からどの作品へも（肖像のボタンは、離れた作品へ直接歩く）
      for (let to = 0; to < ids.length; to++) {
        if (to === from) continue;
        starts.forEach((start, i) => {
          for (let seed = 1; seed <= 3; seed++)
            run(
              `${ids[from]} → ${ids[to]} 比 ${aspect} 始め ${i} 種 ${seed}`,
              `${ids[from]} → ${ids[to]}`,
              { aspect, from, moves: [{ at: 0, to }], seed, ...start },
              true,
            );
          // 「あなたの肖像を描く」のように、用があって向かうとき
          for (let seed = 1; seed <= 2; seed++)
            run(
              `${ids[from]} → ${ids[to]}（まっすぐ） 比 ${aspect} 始め ${i} 種 ${seed}`,
              `${ids[from]} → ${ids[to]}（まっすぐ）`,
              {
                aspect,
                from,
                moves: [{ at: 0, to, direct: true }],
                seed,
                ...start,
              },
              true,
            );
        });
      }
      for (const step of [1, -1] as const) {
        const to = (from + step + ids.length) % ids.length;
        for (let seed = 1; seed <= 3; seed++)
          run(
            `${ids[from]} ${step > 0 ? "次へ" : "戻る"} ${ids[to]} 比 ${aspect} 種 ${seed}`,
            `${ids[from]} ${step > 0 ? "次へ" : "戻る"}`,
            { aspect, from, moves: [{ at: 0, step }], seed },
            true,
          );
        // 歩いている途中で、続けて押す・逆に押す
        for (let at = 0.1; at < 11; at += 0.7)
          for (const second of [1, -1] as const) {
            const moves: Move[] = [
              { at: 0, step },
              { at, step: second },
            ];
            const name = `${ids[from]} ${step > 0 ? "次へ" : "戻る"} → ${at.toFixed(1)} 秒で ${second > 0 ? "次へ" : "戻る"} 比 ${aspect}`;
            run(name, "途中で変える", { aspect, from, moves, seed: 1 }, false);
            run(
              `${name} → 逆`,
              "2 回変える",
              {
                aspect,
                from,
                moves: [...moves, { at: at + 0.6, step: second > 0 ? -1 : 1 }],
                seed: 2,
              },
              false,
            );
          }
      }
    }
  console.log(`${count} 通り`);
  for (const [key, [value, label]] of Object.entries(worst))
    console.log(`  一番悪い ${key}: ${value.toFixed(1)}（${label}）`);
  if (list)
    for (let from = 0; from < ids.length; from++)
      for (let to = 0; to < ids.length; to++) {
        if (from === to) continue;
        const frames = trace({
          aspect: 1.78,
          from,
          moves: [{ at: 0, to }],
          seed: 1,
        });
        const { numbers } = inspect(frames, 1.78, true);
        console.log(
          `${ids[from]} → ${ids[to]} ${frames[frames.length - 1].t.toFixed(1)} 秒`,
          Object.entries(numbers)
            .map(([k, v]) => `${k} ${v.toFixed(0)}`)
            .join(" "),
        );
      }
  console.log(failures.size === 0 ? "問題なし" : `問題 ${failures.size} 種類`);
  for (const [key, { times, example }] of [...failures].sort(
    (a, b) => b[1].times - a[1].times,
  ))
    console.log(`- ${key} ×${times} 例: ${example}`);
  process.exit(failures.size === 0 ? 0 : 1);
}
