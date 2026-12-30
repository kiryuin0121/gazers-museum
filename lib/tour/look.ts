import { Vector3 } from "three/webgpu";
import { smoothstep, wrapAngle } from "./motion";
import { type TourPath, turnPoint } from "./path";
import { PERIMETER, perimeterPoint, type TourStop } from "./stops";

// 歩いている間に見る点（一続きの座標。lib/tour/path.ts）。体より先に進む
// - 展示室の壁沿い: 壁の、絵の高さの点。通り過ぎる絵に目をやりながら、次の作品へ
// - 敷居をまたぐ間: 歩いていく先。着く前に、行く先から次の作品へ目を移す。
//   作品からの振り返りは、TourCamera が時間をかけて行う（ここでは始めから行く先を返す）

// 敷居をまたぐ間に見る、歩く先までの距離（cm）
export const AHEAD_CM = 260;
// 次の作品へ目を移し始める・移し終える距離（見る点から作品まで、cm）
const ARRIVE_CM: [number, number] = [300, 60];

type LookState = {
  s: number;
  target: number;
  direction: number;
  // 見る点を体より先に進める長さ（cm）
  lead: number;
  // 今の体の位置（一続きの座標）と、行く先までの残り（cm）
  body: Vector3;
  left: number;
  // 歩いていく先 AHEAD_CM の所と、敷居をまたぐ歩きか
  ahead: Vector3;
  crossing: boolean;
};

// 見る点 out を、体 body のまわりに回して to へ近づける。点どうしを直線で結ぶと、
// 振り返るときに点が体のすぐそばを通り、首が一瞬で回ってしまう
function turnToward(out: Vector3, to: Vector3, body: Vector3, weight: number) {
  const from = Math.atan2(out.x - body.x, out.z - body.z);
  const turn = Math.atan2(to.x - body.x, to.z - body.z) - from;
  const yaw = from + wrapAngle(turn) * weight;
  const d0 = Math.hypot(out.x - body.x, out.z - body.z);
  const d1 = Math.hypot(to.x - body.x, to.z - body.z);
  const d = d0 + (d1 - d0) * weight;
  out.set(
    body.x + Math.sin(yaw) * d,
    out.y + (to.y - out.y) * weight,
    body.z + Math.cos(yaw) * d,
  );
}

export function createTourLook(stops: TourStop[], path: TourPath) {
  const n = stops.length;
  const { stopS, length } = path;

  // 展示室の壁に沿った周長の座標: 見る点を p に。作品の近くでは作品の中心へ寄せる（部屋の座標）
  const wallPoint = (p: number, out: Vector3) => {
    const { x, z, normal } = perimeterPoint(p);
    out.set(x + normal[0], 0, z + normal[1]);
    for (const stop of stops) {
      if (stop.perimeter === null) continue;
      // 周長の上の、作品までの距離（一周の継ぎ目をまたぐ）
      const d =
        (((p - stop.perimeter) % PERIMETER.length) + PERIMETER.length) %
        PERIMETER.length;
      const w = 1 - smoothstep(0, 120, Math.min(d, PERIMETER.length - d));
      if (w > 0) {
        const c = stop.frame.center;
        const wall = perimeterPoint(stop.perimeter);
        out.x += (c[0] - (wall.x + wall.normal[0])) * w;
        out.y += c[1] * w;
        out.z += (c[2] - (wall.z + wall.normal[1])) * w;
      }
    }
    return out;
  };

  // 作品の通し番号（周をまたいで続く）の、弧長と作品
  const stopAt = (k: number) => {
    const turn = Math.floor(k / n);
    return {
      s: stopS[k - turn * n] + turn * length,
      stop: stops[k - turn * n],
    };
  };
  const isDoorLeg = (k: number) =>
    (stopAt(k).stop.perimeter === null) !==
    (stopAt(k + 1).stop.perimeter === null);
  // 隣の部屋の作品どうしの区間
  const isNextRoomLeg = (k: number) =>
    stopAt(k).stop.perimeter === null && stopAt(k + 1).stop.perimeter === null;
  // s を含む区間（作品 k から k + 1 まで）。境目では、これから歩く側の区間
  const legAt = (s: number, direction: number) => {
    let k = Math.floor((s - stopS[0]) / length) * n - 1;
    while (
      direction > 0 ? stopAt(k + 1).s <= s + 1e-6 : stopAt(k + 1).s < s - 1e-6
    )
      k++;
    return k;
  };
  // 展示室の中の区間が続く間の、通し番号 k の作品の周長の座標（増え続ける値）
  const perimeters = (() => {
    const list: number[] = [];
    let last = Number.NEGATIVE_INFINITY;
    // 隣の部屋の最後の次の作品から始めて、一周の順に
    const first = stops.findLastIndex((s) => s.perimeter === null) + 1;
    for (let i = 0; i < n; i++) {
      const index = (first + i) % n;
      let p = stops[index].perimeter;
      if (p === null) break;
      while (p < last) p += PERIMETER.length;
      list[index] = p;
      last = p;
    }
    return list;
  })();
  const perimeterOf = (k: number) => perimeters[((k % n) + n) % n];

  const stopCenter = (k: number, out: Vector3) => {
    const { s, stop } = stopAt(k);
    out.set(...stop.frame.center);
    return path.turnedAt(s) ? turnPoint(out) : out;
  };

  // 弧長 s の作品の中心
  const centerAt = (s: number, out: Vector3) => {
    let best = 0;
    const local = (((s - stopS[0]) % length) + length) % length;
    stopS.forEach((x, i) => {
      const d = Math.abs(x - stopS[0] - local);
      if (Math.min(d, length - d) < 1) best = i;
    });
    out.set(...stops[best].frame.center);
    return path.turnedAt(s) ? turnPoint(out) : out;
  };

  const center = new Vector3();

  // out: 見る点。ピントは、頭の向きも合わせて lib/tour/gaze.ts で決める
  return function lookAt(state: LookState, out: Vector3): void {
    const { s, target, direction } = state;
    // 目標に着いたら、歩いてきた区間の終わりとして見る（次の区間に移ると、着いた作品から目が離れる）
    const arrived = Math.abs(target - s) < 0.01;
    const k = legAt(arrived ? s - direction * 0.01 : s, direction);
    if (state.crossing || isDoorLeg(k)) {
      // 敷居をまたぐ歩き: 歩いていく先を見て、着く前に、行く先の作品へ目を移す
      out.copy(state.ahead);
      const arrive =
        1 -
        smoothstep(
          ARRIVE_CM[1],
          ARRIVE_CM[0],
          Math.max(0, state.left - state.lead),
        );
      if (arrive > 0)
        turnToward(out, centerAt(target, center), state.body, arrive);
      return;
    }
    const [k0, k1] = direction > 0 ? [k, k + 1] : [k + 1, k];
    const s0 = stopAt(k0).s;
    const s1 = stopAt(k1).s;
    const walked = Math.abs(s - s0);
    const { lead } = state;

    if (isNextRoomLeg(k)) {
      // 並んだ 2 枚の間: 壁の上を、1 枚目から 2 枚目へ
      const t = Math.min(1, (walked + lead) / Math.abs(s1 - s0));
      stopCenter(k0, out).lerp(stopCenter(k1, center), t);
      return;
    }

    // 見る点を先へ。目標の作品と、敷居の手前の作品の先へは行かない
    const p0 = perimeterOf(k0);
    const p1 = perimeterOf(k1);
    const here = p0 + (p1 - p0) * (walked / Math.abs(s1 - s0));
    let last = k1;
    while (
      (target - stopAt(last).s) * direction > 1 &&
      !isDoorLeg(direction > 0 ? last : last - 1)
    )
      last += direction;
    const goal = perimeterOf(last);
    wallPoint(
      direction > 0 ? Math.min(here + lead, goal) : Math.max(here - lead, goal),
      out,
    );
    // 区間の中では、部屋の向きは変わらない（入れ替わるのは隣の部屋の作品の前だけ）
    if (path.turnedAt((s0 + s1) / 2)) turnPoint(out);
  };
}
