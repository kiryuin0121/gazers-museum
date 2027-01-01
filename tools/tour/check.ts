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
import { reversals, wrapAngle } from "@/lib/tour/motion";
import { FPS, type Frame, type Move, makeStops, trace } from "./trace";

const DEG = 180 / Math.PI;
const ASPECTS = [0.46, 1.33, 1.78, 2.4];
const LIMIT = {
  // 頭が一瞬振れて戻る大きさ（度）: 前後 waverS 秒のうちに、同じ側へ行って戻った角度。
  // 角を曲がって敷居や絵へ向き直るゆるやかな入れ替わりは、歩きの一部なので数えない（この幅では 4 度まで）
  waver: 5,
  waverS: 0.3,
  // 上下の向きの往復（度）。歩いている間に、上や下を向いて戻らない
  nod: 0.15,
  // 見ている所のぼけ（0〜1）。目が合わせ直している間も、これより鮮明に保つ
  defocus: 0.12,
  // 画面の中ほどに絵があるのに、どれも鮮明でない時間（秒。敷居をまたがない歩き）
  dull: 0.25,
  // 視線のまわりに実際に映っている面が、どこも鮮明でない時間（秒）。画面全体がぼけて見える
  haze: 0.25,
  // 途中で行き先を変えたとき
  hazeChanged: 0.3,
  // 絵か出入り口の奥が映っているのに、どれも鮮明でなく、壁紙だけが鮮明な時間（秒）
  paper: 0.2,
  // 離れた作品へ直接歩くとき。戸口へ向き直る間に、絵と絵の間の壁を過ぎる
  paperFar: 0.55,
  // 途中で行き先を変えたとき。引き返して回る間に、絵と絵の間の壁を過ぎる分を許す
  paperChanged: 0.8,
  // 歩き出しで一度速まった後の、速さの落ち込み（cm/s）。足が止まって見える
  falter: 4,
  // 壁の絵を見ながら、部屋の角を回るとき
  falterByWall: 11,
  // 縦長の画面で、歩き出して 3 秒より後に、行く先の絵の中ほどが端で切れている時間（秒）
  cut: 0.7,
  // 一度見えた行く先の作品が、画面から外れている時間（秒。途中で向き直らないとき）
  lost: 0.2,
  // 目の位置の加速（cm/s²。歩の揺れをならした値）。体の位置だけ見ると、頭を回した分の目の動きの段が分からない
  // （2026-12-30 に見つかった段では、普段の曲がりに 150 ほど足されていた）
  slide: 110,
  // 向き直りきるまでに、少なくともこれだけは歩いている（cm）
  turning: 28,
  // 隣の部屋へ行くとき、出入り口が見える（頭の向きから 40 度の内に入る）までに歩いてよい距離（cm）。
  // 出入り口が真後ろにあるモナリザの前からは、歩きながら回りきるまでに 150〜205cm 歩く
  // （縦長の画面では回る速さを抑えるので、その分だけ長い）
  blind: 215,
  blindNarrow: 270,
  // 始めの向きから回ってよい角度（度）。一回転しない
  spin: 300,
  // 着くまでの時間（秒）
  seconds: 21.5,
  // 道筋の曲がる向きの入れ替わり
  bends: 3,
  // 普段の速さで、進む向きから外れてよい角度（度）
  strafe: 84,
  // 壁の絵を見ながら歩くとき。真横の絵を見る分と、着く前に壁から少し離れる分
  strafeByWall: 102,
  rate: 85,
  // 途中で行き先を変えたとき
  rateChanged: 110,
  speed: 115,
  // 体の中心から壁と、敷居の柱まで（cm）
  wall: 45,
  // 途中で行き先を変えたとき。肩（中心から約 22cm）は離れている
  wallChanged: 30,
  // 続けて何度も押して一周より長く歩くとき（部屋の中ほどで何度も引き直す）
  wallMany: 25,
  jamb: 35,
  // 開口の中で行き先を続けて変えたとき。ほぼ止まる速さで抜けるので、肩（中心から約 22cm）が当たらなければよい
  jambChanged: 24,
  jambMany: 20,
  // 1 フレームでの速度の変わり方（cm/s²）と、回る速さの変わり方（度/s²）
  accel: 190,
  accelChanged: 305,
  yawAccel: 330,
  yawAccelChanged: 450,
  // 残り 200cm からの、行く先の絵の、見ている向きからのずれ（度）
  aside: 40,
  // 目の位置の 1 フレームの動きが、前のフレームから変わる量（cm。歩の揺れも含めた跳び）
  leap: 0.35,
  // 曲がるときの横向きの加速（cm/s²）
  lateral: 115,
};

type Report = { problems: string[]; numbers: Record<string, number> };

export function inspect(
  frames: Frame[],
  aspect: number,
  // 途中で行き先を変えていない（ふらつきと蛇行は、このときだけ数える）
  single: boolean,
  // 隣の作品へ行く
  near = true,
  // 続けて何度も押した
  many = false,
): Report {
  const stops = makeStops(aspect);
  const halfFov = Math.atan(Math.tan(27.5 / DEG) * aspect) * DEG;
  const problems: string[] = [];
  const rates: number[] = [];
  const curvature: number[] = [];
  // 行く先へ向き直りきるまでに歩いた距離（cm）と、向き直る角度
  let walked = 0;
  let aimedAt = -1;
  // 出入り口が見えるまでに歩いた距離（見えないままくぐったら、くぐるまでの距離）
  let blind = -1;
  // 歩き始めの 5 秒で、一番大きく回った角度
  const turned = (f: Frame) => Math.abs(f.yaw - frames[0].yaw) * DEG;
  const spanYaw = Math.max(...frames.filter((f) => f.t < 5).map(turned));
  const n = {
    waver: 0,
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
    blind: 0,
    nod: 0,
    defocus: 0,
    dull: 0,
    haze: 0,
    paper: 0,
    falter: 0,
    cut: 0,
    lost: 0,
    slide: 0,
    leap: 0,
  };
  let unfocused = 0;
  let hazy = 0;
  let papery = 0;
  let found = 0;
  let missing = 0;
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1];
    const b = frames[i];
    if (b.flipped || b.roomFlipped) {
      // 部屋を回したときに、敷居が画面に入っていないか。止まらずに隣の部屋を通り抜けるときは、奥の敷居が見えたまま回る
      // （離れているうちは、敷居の先に正面の壁しか見えず、展示室の写しと見分けが付かない）
      for (const f of [a]) {
        const sills = (
          f.bodyZ > NEAR_SILL_Z ? [NEAR_SILL_Z, FAR_SILL_Z] : [NEAR_SILL_Z]
        ).filter((z) => !many || Math.abs(z - f.bodyZ) < 400);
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
      if (b.flipped) continue;
    }
    walked += b.speed / FPS;
    if (aimedAt < 0 && turned(b) > 0.92 * spanYaw) aimedAt = walked;
    const toDoor = Math.atan2(-b.bodyX, NEAR_SILL_Z - b.bodyZ);
    if (
      blind < 0 &&
      (Math.abs(wrapAngle(toDoor - b.bodyYaw)) * DEG < 40 ||
        Math.abs(b.bodyZ - NEAR_SILL_Z) < 10)
    )
      blind = walked;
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
    n.defocus = Math.max(n.defocus, a.defocus);
    unfocused = a.dull > 0.25 ? unfocused + 1 / FPS : 0;
    n.dull = Math.max(n.dull, unfocused);
    hazy = a.haze > 0.3 ? hazy + 1 / FPS : 0;
    n.haze = Math.max(n.haze, hazy);
    papery = a.paper > 0.35 ? papery + 1 / FPS : 0;
    n.paper = Math.max(n.paper, papery);
    // 続けて 0.3 秒見えたら、見つけたとみなす
    if (a.goalSeen && a.reached > 0.5) {
      found += 1 / FPS;
      missing = 0;
    } else if (found > 0.3) missing += 1 / FPS;
    n.lost = Math.max(n.lost, missing);
    if (!a.flipped)
      n.accel = Math.max(n.accel, Math.hypot(b.vx - a.vx, b.vz - a.vz) * FPS);
    if (i > 1 && !a.flipped) {
      const o = frames[i - 2];
      const bend = (k: "x" | "y" | "z") => b[k] - 2 * a[k] + o[k];
      n.leap = Math.max(n.leap, Math.hypot(bend("x"), bend("y"), bend("z")));
    }
    // 実際に動いた距離と、速さの食い違い（位置の跳び）
    const moved = Math.hypot(b.bodyX - a.bodyX, b.bodyZ - a.bodyZ) * FPS;
    if (Math.abs(moved - b.speed) > 8)
      problems.push(
        `位置が跳んだ（${b.t.toFixed(2)} 秒、${moved.toFixed(0)} と ${b.speed.toFixed(0)} cm/s）`,
      );
    if (b.speed > 15) {
      const heading = Math.atan2(b.vx, b.vz);
      if (b.speed > 65)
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
    // 近づいているときに、行く先の絵を見ているか
    if (b.left < 200 && b.goalOff !== null && b.reached > 0.9)
      n.aside = Math.max(n.aside, b.goalOff * DEG);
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
  if (gap > 0.05 || (off > 0.06 && Math.abs(off - 180) > 0.06))
    problems.push(
      `着いた所がずれている（${gap.toFixed(2)} cm、${off.toFixed(2)} 度）`,
    );
  // 1 歩より短い揺れを、前後 0.15 秒の平均でならす
  const half = Math.round(0.15 * FPS);
  const mean = (key: "x" | "z") => {
    const sum = [0];
    for (const f of frames) sum.push(sum[sum.length - 1] + f[key]);
    return (i: number) => (sum[i + half + 1] - sum[i - half]) / (2 * half + 1);
  };
  const [eyeX, eyeZ] = [mean("x"), mean("z")];
  const gapFrames = Math.round(0.1 * FPS);
  const edge = 40;
  for (let i = edge; i < frames.length - edge; i++) {
    const bend = (at: (i: number) => number) =>
      at(i - gapFrames) + at(i + gapFrames) - 2 * at(i);
    n.slide = Math.max(n.slide, Math.hypot(bend(eyeX), bend(eyeZ)) * 100);
  }
  // 速さの落ち込み: 前の最大と後の最大の、低いほうからの差（前後 0.2 秒でならす）
  const pace = frames.map((_, i) => {
    const near = frames
      .slice(Math.max(0, i - 12), i + 13)
      .filter((f) => !f.flipped);
    return near.reduce((sum, f) => sum + f.speed, 0) / near.length;
  });
  const later = [...pace];
  for (let i = later.length - 2; i >= 0; i--)
    later[i] = Math.max(later[i], later[i + 1]);
  let fastest = 0;
  pace.forEach((v, i) => {
    fastest = Math.max(fastest, v);
    n.falter = Math.max(n.falter, Math.min(fastest, later[i]) - v);
  });
  // 途中の絵を見ている間に、行く先の絵が画面の端から入ってくるのは数えない
  n.cut =
    frames.filter((f) => f.t > 3 && f.goalCut && f.reached > 0.9).length / FPS;
  // 歩いている間の、頭が行って戻る動き
  const wing = Math.round(LIMIT.waverS * FPS);
  for (let i = wing; i < frames.length - wing; i++) {
    const before = (frames[i].yaw - frames[i - wing].yaw) * DEG;
    const after = (frames[i].yaw - frames[i + wing].yaw) * DEG;
    if (before * after > 0)
      n.waver = Math.max(n.waver, Math.min(Math.abs(before), Math.abs(after)));
  }
  // 上下の往復: 始めと終わりの間から外れた分
  const pitches = frames.map((f) => f.pitch * DEG);
  const ends = [pitches[0], pitches[pitches.length - 1]];
  n.nod = Math.max(
    Math.min(...ends) - Math.min(...pitches),
    Math.max(...pitches) - Math.max(...ends),
  );
  n.bends = reversals(curvature, 12, 1 / FPS);
  if (n.jamb < 1e8) n.blind = blind;
  const over = (
    key:
      | "waver"
      | "spin"
      | "seconds"
      | "rate"
      | "speed"
      | "yawAccel"
      | "aside"
      | "lateral"
      | "nod"
      | "defocus"
      | "dull"
      | "haze"
      | "paper"
      | "cut"
      | "lost"
      | "slide"
      | "leap",
  ) => {
    if (n[key] > LIMIT[key])
      problems.push(`${key} ${n[key].toFixed(2)} > ${LIMIT[key]}`);
  };
  over("speed");
  if (n.accel > (single ? LIMIT.accel : LIMIT.accelChanged))
    problems.push(`accel ${n.accel.toFixed(0)}`);
  over("leap");
  over("defocus");
  if (single) over("haze");
  else if (n.haze > LIMIT.hazeChanged)
    problems.push(`haze ${n.haze.toFixed(2)} > ${LIMIT.hazeChanged}`);
  if (single && near) over("paper");
  else if (single && n.paper > LIMIT.paperFar)
    problems.push(`paper ${n.paper.toFixed(2)} > ${LIMIT.paperFar}`);
  else if (n.paper > LIMIT.paperChanged)
    problems.push(`paper ${n.paper.toFixed(2)}`);
  if (single) {
    const byWall = frames.some((f) => f.reached < 0.5);
    const sideways = byWall ? LIMIT.strafeByWall : LIMIT.strafe;
    if (n.strafe > sideways)
      problems.push(`strafe ${n.strafe.toFixed(2)} > ${sideways}`);
    if (near) {
      over("spin");
      over("seconds");
    }
    // その場で向きを合わせきってから歩き出していないか（人は、体が回りきる前に歩き出す）
    if (spanYaw > 60 && n.seconds > 5 && aimedAt < LIMIT.turning)
      problems.push(`向きを合わせてから歩き出す（${aimedAt.toFixed(0)} cm）`);
    over("aside");
    over("nod");
    if (n.jamb > 1e8) over("dull");
    over("slide");
    if (near && aspect < 0.7) over("cut");
    // 絵へ寄っている途中から歩き出すときは一度止まり、離れた作品へは部屋の角を曲がる所で遅くなる
    const slower = byWall ? LIMIT.falterByWall : LIMIT.falter;
    if (near && frames[1].speed < 5 && n.falter > slower)
      problems.push(`falter ${n.falter.toFixed(2)} > ${slower}`);
    if (near) over("lost");
    over("lateral");
    if (n.blind > (aspect < 0.7 ? LIMIT.blindNarrow : LIMIT.blind))
      problems.push(`blind ${n.blind.toFixed(0)}`);
    over("rate");
    over("yawAccel");
    over("waver");
    // 敷居をくぐるときは、部屋に入ってから絵の方へ曲がる分だけ多い
    if (n.bends > LIMIT.bends + (n.jamb < 1e8 ? 1 : 0))
      problems.push(`道筋が蛇行する（${n.bends}）`);
  }
  if (!single && n.rate > LIMIT.rateChanged)
    problems.push(`rate ${n.rate.toFixed(0)}`);
  if (!single && n.yawAccel > LIMIT.yawAccelChanged)
    problems.push(`yawAccel ${n.yawAccel.toFixed(0)}`);
  if (
    n.wall < (many ? LIMIT.wallMany : single ? LIMIT.wall : LIMIT.wallChanged)
  )
    problems.push(`壁まで ${n.wall.toFixed(0)} cm`);
  if (
    n.jamb < (many ? LIMIT.jambMany : single ? LIMIT.jamb : LIMIT.jambChanged)
  )
    problems.push(`敷居の柱まで ${n.jamb.toFixed(0)} cm`);
  return { problems, numbers: n };
}

// 画面の比と、歩き出す作品ごとに分けて流せる: bun tools/tour/check.ts --aspect=1.78 --from=0
const only = process.argv.find((a) => a.startsWith("--aspect="))?.slice(9);
const onlyFrom = process.argv.find((a) => a.startsWith("--from="))?.slice(7);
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
    // 着くはずの作品
    expected: number | null = null,
  ) => {
    count++;
    const frames = trace(options);
    const { problems, numbers } = inspect(
      frames,
      options.aspect,
      single,
      frames.length < 2 ||
        [1, ids.length - 1].includes(
          (frames[frames.length - 1].goal - options.from + ids.length) %
            ids.length,
        ),
      options.moves.length > 3,
    );
    if (frames.length >= 60 * FPS) problems.push("着かない");
    else if (expected !== null && frames[frames.length - 1].goal !== expected)
      problems.push(`${ids[frames[frames.length - 1].goal]} に着いた`);
    for (const [key, value] of Object.entries(numbers)) {
      if (
        !single &&
        ["waver", "bends", "strafe", "blind", "lost"].includes(key)
      )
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
      if (onlyFrom !== undefined && from !== Number(onlyFrom)) continue;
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
            // 逆を押したら、歩き出した作品へ戻る
            run(
              name,
              "途中で変える",
              { aspect, from, moves, seed: 1 },
              false,
              second === step ? null : from,
            );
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
        // 続けて何度も押す（一周より長く歩く）
        for (const times of [5, 8])
          run(
            `${ids[from]} ${step > 0 ? "次へ" : "戻る"} ×${times} 比 ${aspect}`,
            "続けて押す",
            {
              aspect,
              from,
              moves: Array.from({ length: times }, (_, i) => ({
                at: i * 0.4,
                step,
              })),
              seed: 1,
            },
            false,
          );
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
