import { mod, smoothstep } from "./motion";

// 同じ部屋の中を歩く間に見る所。視線は壁の上を、見ていた絵から行く先の絵まで、歩みに合わせて一方へ進む。
// 途中の絵は、進む側から画面に入り、真ん中を通って、後ろへ抜けていく。行く先の絵は、その列の最後に来る。
// 行く先の絵を見つけしだい捉えると、途中の絵は一瞬しか映らず、絵を見て回っているように見えない（2026-12-30 に不合格）

type P = { x: number; z: number };
// 壁の内側の四角（一続きの座標）
export type Walls = { halfWidth: number; z0: number; z1: number };

// 視線が、体の真横より先を見る距離（壁の上、cm）と、行く先の絵の手前でのその割合
const LEAD_CM = 120;
const LEAD_AT_GOAL = 0.4;
const LEAD_LESS_CM: [number, number] = [120, 420];
// 隣の部屋の 2 枚の間は短く、すぐに割合が下がると、途中の絵から行く先へ視線が移るのが着く間際になる。これより下げない
// （横長の画面と縦長の画面）
const LEAD_BESIDE: [number, number] = [0.2, 1];
// 角を曲がる間に、前の壁から次の壁へ視線を移す幅。2 つの壁までの距離の比の対数で測る（大きいほど早くから移す）
const CORNER = 0.8;
// 敷居から入って角を曲がるときは、次の壁までの距離（cm）がこの間で縮むにつれて移す（始めは次の壁のほうが近く見える
// ことがあるので、距離の比では測れない）
const CORNER_ENTERED_CM: [number, number] = [180, 520];
// 曲がる先を、体より早く見る（同じ測り方で。横長の画面と縦長の画面）
const CORNER_AHEAD: [number, number] = [0.7, 0.9];
// 出発と行く先の絵からこれより近い絵は、途中の絵に数えない（cm）
const NEAR_END_CM = 75;
// 歩みと同じ速さで視線を進めると、絵と絵の間が画面の幅より広い縦長では、壁紙しか映らない時間ができる。
// 絵の前に長くとどまり、間は早く渡る割合（横長の画面と縦長の画面）
const CROSS: [number, number] = [0.8, 0.9];
// 敷居から入ったときと、隣の部屋の 2 枚の間での同じ割合。絵の間が狭いので、横長では弱める
const CROSS_LESS: [number, number] = [0.3, 0.9];
// 間を渡る長さ（歩みで測って cm）。絵の間がこれより広い分は、手前の絵と次の絵にとどまる
const CROSS_CM: [number, number] = [150, 110];
// 行く先の絵の所で、視線の進みをなめらかに止める広さ（cm）
const SETTLE_CM = 60;
// 行く先の絵のこの距離（cm）までは、途中の絵を見ているので、ピントを行く先へ移さない
const REACH_CM: [number, number] = [40, 170];
// 一周のこの割合より遠回りになるなら、反対へ進む（視線がすでに行く先を少し過ぎている）
const ROUND = 0.75;

export type Sweep = {
  // 体が at にあるときに見る点を out に入れ、視線が行く先の絵に届いた割合（0〜1）を返す。
  // ahead: 体より先を見ている割合（歩き出しに 0 から上げる）、left: 着くまでの残り（cm）
  at(at: P, ahead: number, left: number, out: P): number;
};

export function planSweep({
  walls: { halfWidth, z0, z1 },
  from,
  yaw,
  goal,
  direction,
  pictures,
  narrow,
  entered,
}: {
  walls: Walls;
  // 今の位置と、頭の向き
  from: P;
  yaw: number;
  goal: P;
  // 壁を回る向き（奥の壁を右へ進むのが 1）。null なら近いほう
  direction: number | null;
  // 壁の絵
  pictures: P[];
  // 縦長の画面の度合い（0〜1）
  narrow: number;
  // 敷居から入ってきたか
  entered: boolean;
}): Sweep | null {
  const mix = ([wide, tall]: [number, number]) => wide + (tall - wide) * narrow;
  const cross = mix(entered || direction === null ? CROSS_LESS : CROSS);
  const crossCm = mix(CROSS_CM);
  const leadLeast = direction === null ? mix(LEAD_BESIDE) : 0;
  const cornerAhead = mix(CORNER_AHEAD);
  const width = 2 * halfWidth;
  const depth = z1 - z0;
  const around = 2 * (width + depth);

  // 壁の上の点と、壁の周の目盛り（奥の壁の左端から、右回り）
  const markOf = ({ x, z }: P): number => {
    const near = [z - z0, halfWidth - x, z1 - z, x + halfWidth];
    const wall = near.indexOf(Math.min(...near));
    if (wall === 0) return x + halfWidth;
    if (wall === 1) return width + z - z0;
    if (wall === 2) return width + depth + halfWidth - x;
    return 2 * width + depth + z1 - z;
  };
  const pointAt = (mark: number, out: P) => {
    const m = mod(mark, around);
    if (m < width) {
      out.x = m - halfWidth;
      out.z = z0;
    } else if (m < width + depth) {
      out.x = halfWidth;
      out.z = z0 + m - width;
    } else if (m < 2 * width + depth) {
      out.x = halfWidth - (m - width - depth);
      out.z = z1;
    } else {
      out.x = -halfWidth;
      out.z = z1 - (m - 2 * width - depth);
    }
  };

  // 今の頭の向きの先にある、壁の上の点
  const dx = Math.sin(yaw);
  const dz = Math.cos(yaw);
  const reach = Math.min(
    Math.abs(dx) < 1e-6 ? 1e9 : (Math.sign(dx) * halfWidth - from.x) / dx,
    Math.abs(dz) < 1e-6 ? 1e9 : ((dz > 0 ? z1 : z0) - from.z) / dz,
  );
  const start = markOf({ x: from.x + dx * reach, z: from.z + dz * reach });
  const end = markOf(goal);
  const right = mod(end - start, around);
  let way = direction ?? (right < around / 2 ? 1 : -1);
  if (mod((end - start) * way, around) > ROUND * around) way = -way;
  const span = mod((end - start) * way, around);

  // 前を通る壁を順に並べ、体がどの壁の、始めからどれだけ進んだ所の前にいるかを測る。
  // 角では 2 つの壁の間をなめらかに移る（一番近い壁で決めると、角で跳ぶ）
  const marks = [0, width, width + depth, 2 * width + depth];
  const wallOf = (mark: number) =>
    marks.findLastIndex((m) => m <= mod(mark, around));
  const passing = [wallOf(start)];
  // 視線の始めの壁から、行く先の絵の壁まで
  for (let gone = 0; passing.length < 5; ) {
    const wall = passing[passing.length - 1];
    const long = wall % 2 === 0 ? width : depth;
    const into = mod(start + way * gone - marks[wall], around);
    gone += passing.length === 1 ? (way > 0 ? long - into : into) : long;
    if (gone >= span) break;
    passing.push(mod(wall + way, 4));
  }
  const awayFrom = (wall: number, { x, z }: P) =>
    Math.max(1, [z - z0, halfWidth - x, z1 - z, x + halfWidth][wall]);
  const beside = (wall: number, { x, z }: P) =>
    marks[wall] + [x + halfWidth, z - z0, halfWidth - x, z1 - z][wall];
  // 始めの壁の上の点からの、壁の周に沿った距離（始めより後ろなら負）
  const goneTo = (wall: number, at: P, order: number) => {
    const off = (beside(wall, at) - start) * way;
    return order === 0
      ? off - around * Math.round(off / around)
      : off - around * Math.round((off - span / 2) / around);
  };
  const turnedBetween = (a: number, b: number, at: P) =>
    entered
      ? 1 - smoothstep(...CORNER_ENTERED_CM, awayFrom(b, at))
      : smoothstep(
          -CORNER - cornerAhead,
          CORNER - cornerAhead,
          Math.log(awayFrom(a, at) / awayFrom(b, at)),
        );
  const progress = (at: P) => {
    let gone = goneTo(passing[0], at, 0);
    for (let i = 1; i < passing.length; i++) {
      const [a, b] = [passing[i - 1], passing[i]];
      const turned = turnedBetween(a, b, at);
      gone += (goneTo(b, at, i) - goneTo(a, at, i - 1)) * turned;
    }
    return gone;
  };
  const from0 = progress(from);

  // 途中の絵の、始めからの距離
  const passed = pictures
    .map((p) => mod((markOf(p) - start) * way, around))
    .filter((at) => at > NEAR_END_CM && at < span - NEAR_END_CM);
  // 途中に絵が無ければ、何も無い壁を見て歩くことになる
  if (passed.length === 0) return null;
  const rests = [0, ...passed.sort((a, b) => a - b), span];

  return {
    at(at, ahead, left, out) {
      const lead =
        LEAD_CM *
        (LEAD_AT_GOAL +
          (1 - LEAD_AT_GOAL) *
            Math.max(leadLeast, smoothstep(...LEAD_LESS_CM, left)));
      const gone = progress(at) + lead * ahead - from0 * (1 - ahead);
      // 行く先でなめらかに止める。着くときには、ちょうど行く先を見る
      const over = Math.log1p(Math.exp((gone - span) / SETTLE_CM)) * SETTLE_CM;
      let to = Math.max(0, gone - over);
      to += (span - to) * (1 - smoothstep(0, 120, left));
      const next = rests.findIndex((rest) => rest > to);
      if (next > 0) {
        const [a, b] = [rests[next - 1], rests[next]];
        const stay = Math.max(0, (b - a - crossCm) / 2);
        to += (a + (b - a) * smoothstep(a + stay, b - stay, to) - to) * cross;
      }
      pointAt(start + way * to, out);
      return 1 - smoothstep(...REACH_CM, span - to);
    },
  };
}
