import { Vector3 } from "three/webgpu";
import {
  DOORWAY,
  FLOOR_Y,
  STOP_ORDER,
  VIEWER_EYE_HEIGHT_CM,
  WALL_THICKNESS_CM,
} from "@/lib/galleryRoom";
import {
  FAR_SILL_Z,
  NEAR_SILL_Z,
  roomBoundsAt,
  TURN_CENTER_Z,
} from "@/lib/nextRoom";
import { advanceGait, footfallForce, gaitPose, heelLanded } from "./gait";
import { bank, eyeShift, turnSteps } from "./head";
import { mod, smoothstep, wrapAngle } from "./motion";
import {
  buildCurve,
  buildPace,
  COAST_S,
  type Curve,
  coast,
  type Easing,
  easeBends,
  type Look,
  type Pace,
  type Point,
  planYaw,
  smoother,
  type Winding,
  type YawPlan,
} from "./plan";
import type { TourStop } from "./stops";
import {
  type Bounds,
  findGlance,
  type Glance,
  type Sight,
  standOff,
} from "./stroll";

// 作品から作品へ歩く人（描画に依存しない。tools/tour/check.ts で全経路を検査する）。
// 動きの計画は lib/tour/plan.ts、画面に出すのは components/canvas/TourCamera.tsx。
//
// 立って見ていた所から歩き出すときは、途中の絵に引かれて寄り道する（lib/tour/stroll.ts）。
// 歩いている途中で行く先を変えたら、急いでいるとみて、寄り道せずに向かう。間にある敷居は多くても 1 つ。
// 隣の部屋の 2 つの敷居は、部屋の真ん中を軸に 180° 回すとどちらも展示室の入口に重なる（lib/nextRoom.ts）。
// 一周の向きに合う側の敷居を使うために、どの敷居も画面に入っていないときに、隣の部屋（と、中にいれば見る人）を回す

// 毎回の揺らぎ: 速さと、歩き出す向き（度）
const SPEED_JITTER = 0.05;
const LEAVE_JITTER_DEG = 4;
// 歩いている間に見る高さ（度。床の少し先へ目を落とす）と、絵の高さから移す・絵の高さへ移す時間（秒）
const WALK_PITCH = (-1.5 * Math.PI) / 180;
const PITCH_OUT_S = 1.6;
const PITCH_IN_S = 3.2;
// 目の高さを、立った高さへ戻す時間（秒）
const HEIGHT_S = 1.2;
// 歩き出しの歩の進み: 両足で立った所から踏み出し、最初のかかとが着くまで
const FIRST_STEP_PHASE = 0.4;
// その場で踏み替えるときの体の揺れを、歩く速さに直した値（cm/s。1 秒に 1.5 歩踏み替えるとき）
const TURN_SWAY_SPEED = 48;
const TURN_SWAY_STEPS = 1.5;
// 体が揺れても、この距離（cm）の物が画面で動かないように、目がこの割合だけ打ち消す（前庭動眼反射）
const STEADY_CM = 350;
const STEADY_SHARE = 0.85;
// 歩いている間のピント: 進む先の距離（cm）、目を離す時間（秒）、行く先の絵へ合わせ始める・合わせる残りの距離（cm）
const FOCUS_AHEAD_CM = 600;
const FOCUS_OUT_S = 1.4;
const FOCUS_IN_CM: [number, number] = [330, 90];
// ピントを移しきる・移し始める、行く先の絵の、見ている向きからのずれ（ラジアン）
const FOCUS_ASIDE: [number, number] = [0.2, 0.5];
// 目が動き出す、次の作品までの残りの距離（cm）
const AWAKE_WITHIN_CM = 300;
// 敷居の上に居るとみなす距離（cm）。ここからは、敷居の真ん中を通る点を置かない
const ON_SILL_CM = 60;
// 敷居の柱から離れて通る距離（cm）
const JAMB_ROOM_CM = 48;
// 敷居が画面に入っているかの判定の余裕（ラジアン）
const DOOR_MARGIN = 0.07;
// 無理なく頭を回せる速さ（ラジアン/秒）と変わり方（ラジアン/秒²）。超えるときに試す、歩き出しの遅さ
const EASY_RATE = (74 * Math.PI) / 180;
const EASY_ACCEL = (290 * Math.PI) / 180;
const STRETCHES = [1.25, 1.6, 2.1, 2.8];
// 絵に背を向ける側が 2 通りあるとき、一周の向きの側を選びやすくする割合
const LOOP_SIDE_BIAS = 0.9;
// 寄り道する歩き。見終えた絵に目を残している時間（秒）と、歩き出しの足のゆるさ
const LINGER_S: [number, number] = [0.4, 0.75];
// 出る足のゆるめ方: 向き直る角度が小さいとき・大きいとき（下がりながら回るので、回り切るまで速く歩かない）
const LINGER_EASE = {
  turn: [(40 * Math.PI) / 180, (120 * Math.PI) / 180] as [number, number],
  reach: [90, 180] as [number, number],
  speed: [0.78, 0.46] as [number, number],
};
// 歩き出しの早さ（普段の歩き出しに対する時間の割合）と、近寄る途中の勢いを消す時間（秒）
const STEP_BACK_SOON = 0.72;
const STEP_BACK_COAST_S = 0.55;
// 引かれた絵の近くでの速さの割合と、そこから目を離すまでの時間（秒）: しっかり見る絵・通りすがりに見る絵
const GAZE = {
  slow: [0.17, 0.3] as [number, number],
  dwell: [0.1, 0.6] as [number, number],
};
const GLIMPSE = {
  slow: [0.6, 0.75] as [number, number],
  dwell: [-0.2, 0.1] as [number, number],
};
// しっかり見るときに立つ距離から、どれだけ遠いと、目をやるだけになるか（cm）
const FAR_CM: [number, number] = [45, 130];
// 足をゆるめる前後の幅（cm）
const GLANCE_REACH_CM = 95;
// 敷居をまたぐとき、次の部屋を見渡して足をゆるめる
const SILL_EASE = { reach: 120, speed: 0.72 };
// 寄り道の選び直し: 長すぎる時間（秒）、速く歩きながら進む向きから頭が外れてよい角度・回ってよい角度（ラジアン）、
// 頭が左右に振れてよい回数、振れとみなす角度（ラジアン）、試す数
const EASY_SECONDS = 16;
const EASY_ASIDE = (72 * Math.PI) / 180;
const EASY_SPIN = (275 * Math.PI) / 180;
const FAST_CMPS = 62;
// 着くまでこの時間（秒）になったら、行く先の絵からこの角度（ラジアン）の内を見ている
const LATE_S = 2.4;
const EASY_LATE = (38 * Math.PI) / 180;
// 残りの道のりがこれより短く（cm）、途中の絵から目を離してこれだけ経ったら（秒）、行く先の絵から
// 外れてよい角度（ラジアン）
const ASTRAY = { within: 200, after: 1.6, easy: (34 * Math.PI) / 180 };
// 曲がるときの、無理のない横向きの加速（cm/s²）
const EASY_SIDEWAYS = 100;
const EASY_SWINGS = 1;
// 一度回した頭を、逆へ戻してよい角度（ラジアン）
const EASY_BACK = (90 * Math.PI) / 180;
// 一直線の歩きとみなす: 道のりがこれより長く（cm）、ふくらみがこれより小さく（cm）、
// 途中の絵を見ても、行く先からこの角度（ラジアン）より目が離れない
const DIRECT = { over: 400, bulge: 45, away: (38 * Math.PI) / 180 };
const SWING = (8 * Math.PI) / 180;
const MOST_TRIES = 9;
// 部屋をまたぐとき、両方の部屋で絵に目を向ける割合
const BOTH_ROOMS = 0.4;
// 寄り道する歩きで、敷居の柱から離れて通る距離（cm）
const STROLL_JAMB_CM = 45;
// 敷居へ歩く間に見ている、敷居の先の点（cm）と、頭がそこから外れてよい角度（ラジアン）
const BEYOND_SILL_CM = 140;
const SILL_WITHIN = (9 * Math.PI) / 180;
// 敷居をまっすぐくぐるとき、手前と先で通る点（cm）
const SILL_STRAIGHT_CM = 40;
// 長い道のりを一定の速さで歩き続けないように、途中で少しゆるめる所
const DRIFT = {
  over: 650,
  at: [0.35, 0.8] as [number, number],
  reach: 190,
  speed: [0.72, 0.86] as [number, number],
};
// 1 枚の絵に目を向けている、一番長い・短い時間（秒）
const LOOK_S: [number, number] = [0.8, 2.6];
// 遠くの絵では、その一番長い時間を、これだけ縮める（秒）
const FAR_LOOK_LESS_S = 1.3;
// 頭が次の絵へ移るのにかける時間: 始めの分（秒）と、1 秒に回す角度（ラジアン）
const TURN_BASE_S = 0.45;
const TURN_RATE = (60 * Math.PI) / 180;
// 目だけで見て、頭が回りきらない角度（ラジアン）
const LOOK_WITHIN = (6 * Math.PI) / 180;
const LINGER_WITHIN = (5 * Math.PI) / 180;
// 2 枚目に引かれるのは、残りの道のりがこれより長いとき（cm）
const SECOND_CM = 400;
const SECOND_SHARE = 0.35;
// 見たばかりとみなす絵の数
const REMEMBER = 4;
// 敷居のこれだけ手前（cm）から、くぐる先を見ている
const SILL_AHEAD_CM = 140;
// 壁と敷居から、寄り道する所まで（cm）
const WALL_ROOM_CM = 100;
// 絵の高さへ頭を上げ下げする割合と、その前後の時間（秒）
const LOOK_PITCH_SHARE = 0.75;
const LOOK_PITCH_S = 0.9;
// ピントが途中の絵へ移る時間（秒）
const LOOK_FOCUS_S = 0.7;
// まわりをぼかす強さ（止まって鑑賞しているときに対する割合）
const LOOK_FOCUS_SHARE = 0.45;

// 歩き出すときの、今の頭の位置・向きと動き（部屋の座標）
export type BodyPose = {
  position: Vector3;
  // 床の上の速度（cm/s）
  velocity: Point;
  // 頭の向きと、その動き（ラジアン、ラジアン/秒）
  yaw: number;
  yawRate: number;
  pitch: number;
  pitchRate: number;
  roll: number;
  focus: Vector3;
  // 画面の横の画角の半分（ラジアン）
  halfFov: number;
};

// 途中で見る絵と、見ている間（秒）
type Seen = { id: string; center: Vector3; from: number; to: number };

type Plan = {
  t: number;
  seen: Seen[];
  // 見終えた絵に目を残している時間（秒）
  linger: number;
  // 歩き出したときの勢いを消す時間（秒）
  coastS: number;
  duration: number;
  origin: Point;
  // 歩き出したときの速度と加速（消していく）
  v0: Point;
  a0: Point;
  curve: Curve;
  pace: Pace;
  yaw: YawPlan;
  endYaw: number;
  y0: number;
  pitch0: number;
  pitchRate0: number;
  pitch1: number;
  eyeRef0: Point;
  focus0: Vector3;
  overview0: number;
  roll0: number;
  // 行く先の絵へピントを移した割合
  inward: number;
};

const turnPoint = <T extends Point>(p: T): T => {
  p.x = -p.x;
  p.z = 2 * TURN_CENTER_Z - p.z;
  return p;
};
// 立っていたときの頭の傾きを戻した割合
const rollBack = (t: number) => smoother(t / HEIGHT_S);
// from から to まで 1 になり、その前後 edge 秒でなめらかに 0 へ戻る
const during = (t: number, from: number, to: number, edge: number) =>
  smoother((t - from + edge) / edge) * (1 - smoother((t - to) / edge));
// 頭の回る向きが入れ替わる回数（小さな振れは数えない）と、一番大きく戻る角度（ラジアン）
function swings(yaw: YawPlan, duration: number) {
  const start = yaw.at(0).yaw;
  let [count, side, far, back] = [0, 0, 0, 0];
  // 今の側へ一番進んだ所から、戻った角度
  let from = 0;
  for (let t = 0; t <= duration; t += 0.1) {
    const angle = yaw.at(t).yaw - start;
    if (side === 0) {
      if (Math.abs(angle) > SWING) [side, far] = [Math.sign(angle), angle];
    } else if ((far - angle) * side > SWING) {
      [side, from, far] = [-side, far, angle];
      count++;
    } else far = side * Math.max(side * far, side * angle);
    if (count > 0) back = Math.max(back, Math.abs(far - from));
  }
  return { count, back };
}
// 寄り道する歩きの、無理のある度合い（0 なら無理が無い）
function awkwardness(
  way: { curve: Curve; pace: Pace; yaw: YawPlan; seen: Seen[] },
  goal: Vector3,
): number {
  const { curve, pace, yaw, seen } = way;
  let aside = 0;
  // 曲がるときの横向きの加速（cm/s²）と、着く手前で行く先の絵から外れている角度
  let sideways = 0;
  let astray = 0;
  const free = Math.max(0, ...seen.map((s) => s.to)) + ASTRAY.after;
  // 行く先へまっすぐの線からのふくらみ（cm）と、行く先から目を離した角度
  const start = curve.at(0);
  const stop = curve.at(curve.length);
  const chord = Math.hypot(stop.x - start.x, stop.z - start.z);
  let bulge = 0;
  let away = 0;
  let before = curve.at(0).heading;
  for (let t = 0; t < pace.duration; t += 0.1) {
    const { d, v } = pace.at(t);
    const { x, z, heading } = curve.at(d);
    const facing = yaw.at(t).yaw;
    sideways = Math.max(
      sideways,
      (Math.abs(wrapAngle(heading - before)) / 0.1) * v,
    );
    before = heading;
    bulge = Math.max(
      bulge,
      Math.abs(
        (x - start.x) * (stop.z - start.z) - (z - start.z) * (stop.x - start.x),
      ) / Math.max(1, chord),
    );
    if (seen.some((s) => t >= s.from && t <= s.to))
      away = Math.max(
        away,
        Math.abs(wrapAngle(Math.atan2(goal.x - x, goal.z - z) - facing)),
      );
    if (v > FAST_CMPS)
      aside = Math.max(aside, Math.abs(wrapAngle(heading - facing)));
    if (curve.length - d < ASTRAY.within && t > free)
      astray = Math.max(
        astray,
        Math.abs(wrapAngle(Math.atan2(goal.x - x, goal.z - z) - facing)),
      );
  }
  const end = yaw.at(pace.duration).yaw;
  const spin = Math.abs(end - yaw.at(0).yaw);
  // 着く直前まで、よそを見ていないか
  const late = Math.abs(end - yaw.at(pace.duration - LATE_S).yaw);
  const { count, back } = swings(yaw, pace.duration);
  // 行く先のすぐ隣の絵を見ながら、一直線に歩いていないか
  const direct =
    chord > DIRECT.over && away < DIRECT.away
      ? Math.max(0, 1 - bulge / DIRECT.bulge)
      : 0;
  return (
    2 * direct +
    Math.max(0, back - EASY_BACK) * 2 +
    Math.max(0, count - EASY_SWINGS) +
    Math.max(0, pace.duration - EASY_SECONDS) / 2 +
    Math.max(0, aside - EASY_ASIDE) * 4 +
    Math.max(0, late - EASY_LATE) * 4 +
    Math.max(0, astray - ASTRAY.easy) * 4 +
    Math.max(0, sideways - EASY_SIDEWAYS) / 20 +
    Math.max(0, spin - EASY_SPIN) * 4
  );
}
const negate = (p: Point): Point => ({ x: -p.x, z: -p.z });
const ahead = (yaw: number): Point => ({ x: Math.sin(yaw), z: Math.cos(yaw) });

export function createWalker(
  stops: TourStop[],
  initialStop: number,
  rand: () => number = Math.random,
  // 途中で目に入る絵（回していない部屋の座標）
  sights: Sight[] = [],
) {
  const eyeY = FLOOR_Y + VIEWER_EYE_HEIGHT_CM;
  const n = stops.length;
  const inNextRoom = (k: number) => stops[k].perimeter === null;
  const state = {
    walking: false,
    // 止まっている（歩いているなら、向かっている）作品と、一周のどちら向きに進んでいるか
    goal: initialStop,
    direction: 1 as 1 | -1,
    // 隣の部屋を回しているか
    turned: false,
    // 体の位置と動き（揺れと、頭を回した分を含まない）
    x: 0,
    z: 0,
    v: { x: 0, z: 0 },
    a: { x: 0, z: 0 },
    yaw: 0,
    yawRate: 0,
    yawAccel: 0,
    pitch: 0,
    pitchRate: 0,
    y: eyeY,
    eyeRef: { x: 0, z: 0 },
    // 途中で見ている絵
    looking: null as string | null,
    // 歩数（lib/tour/gait.ts）
    phase: 0,
  };
  let plan: Plan | null = null;
  // 見たばかりの絵（新しい順）
  let remembered: string[] = [];
  // 1 フレーム分の結果（部屋の座標）
  const out = {
    position: new Vector3(),
    yaw: 0,
    pitch: 0,
    roll: 0,
    focus: new Vector3(),
    // 部屋全体を見渡している割合（0〜1）
    overview: 0,
    // かかとが着いたら、その強さ
    footfall: null as number | null,
    // この歩きの進み（0〜1）
    progress: 1,
    // 次に着く作品（近づくまでは -1）
    approaching: initialStop,
    // 着いたら、その作品の番号
    arrived: null as number | null,
  };

  // 作品の前に立つ位置・向き・絵の中心（今の部屋の向きで）
  const standAt = (k: number) => {
    const { frame, viewingDistance } = stops[k];
    const turned = inNextRoom(k) && state.turned;
    const normal = ahead(frame.yaw);
    const center = new Vector3(...frame.center);
    const at = {
      x: center.x + normal.x * viewingDistance,
      z: center.z + normal.z * viewingDistance,
    };
    if (turned) {
      turnPoint(at);
      turnPoint(center);
    }
    return {
      at,
      center,
      facing: wrapAngle(frame.yaw + Math.PI + (turned ? Math.PI : 0)),
      pitch: Math.atan2(center.y - eyeY, viewingDistance),
    };
  };

  // 敷居（部屋の出入り口）が、画面に入っているか
  const sillInView = (at: Point, yaw: number, halfFov: number) =>
    (at.z > NEAR_SILL_Z ? [NEAR_SILL_Z, FAR_SILL_Z] : [NEAR_SILL_Z]).some(
      (z) => {
        const angles = [-1, 0, 1].map((side) =>
          wrapAngle(
            Math.atan2((side * DOORWAY.width) / 2 - at.x, z - at.z) - yaw,
          ),
        );
        // 敷居の中に居るときは、いつも見えているとみなす
        if (Math.abs(z - at.z) < ON_SILL_CM && Math.abs(at.x) < DOORWAY.width)
          return true;
        return angles.some((a) => Math.abs(a) < halfFov + DOOR_MARGIN);
      },
    );

  // 隣の部屋を回す。中にいれば、見る人も一緒に回す
  const turnRoom = () => {
    const w = state;
    w.turned = !w.turned;
    if (w.z <= NEAR_SILL_Z) return;
    turnPoint(w);
    w.v = negate(w.v);
    w.a = negate(w.a);
    w.eyeRef = negate(w.eyeRef);
    w.yaw = wrapAngle(w.yaw + Math.PI);
    turnPoint(out.focus);
  };

  // 今の位置から作品 k まで、turnSide の側へ回って着く曲線
  const curveTo = (k: number, turnSide: number, jitter: number) => {
    const w = state;
    const goal = standAt(k);
    const from = {
      x: w.x + coast(w.v.x, w.a.x, COAST_S).d,
      z: w.z + coast(w.v.z, w.a.z, COAST_S).d,
    };
    const speed = Math.hypot(w.v.x, w.v.z);
    const crosses = from.z > NEAR_SILL_Z !== goal.at.z > NEAR_SILL_Z;
    const build = (via: Point | null) => {
      const curve = buildCurve({
        from,
        yaw: w.yaw,
        leave: speed > 20 ? Math.atan2(w.v.x, w.v.z) : w.yaw + Math.PI,
        to: goal.at,
        toFacing: goal.facing,
        vias: via ? [via] : [],
        backAway: false,
        turnSide,
        jitter,
      });
      // 歩いている勢いが消えるまでは、曲線の手前を通る
      const { at } = buildPace(curve.length, 0, 0, 1, 0);
      let room = jambRoom(curve);
      for (let t = 0; t < COAST_S; t += 0.1) {
        const { x, z } = curve.at(at(t).d);
        room = Math.min(
          room,
          jambRoomAt({
            x: x + w.x + coast(w.v.x, w.a.x, t).d - from.x,
            z: z + w.z + coast(w.v.z, w.a.z, t).d - from.z,
          }),
        );
      }
      return { curve, room };
    };
    // 敷居のすぐそばで行く先が変わったときは、柱に近づかない通り方を選ぶ（中央 → そのまま → 敷居の手前か先の点）
    const side = goal.at.z > NEAR_SILL_Z ? 1 : -1;
    const vias = [
      ...(crosses && Math.abs(from.z - NEAR_SILL_Z) > ON_SILL_CM
        ? [{ x: 0, z: NEAR_SILL_Z }]
        : [null]),
      ...[0.5, 0].flatMap((share) =>
        [60, 100].map((d) => ({
          x: from.x * share,
          z: NEAR_SILL_Z + side * d,
        })),
      ),
    ];
    let best = build(vias[0]);
    for (const via of vias.slice(1)) {
      if (best.room >= JAMB_ROOM_CM) break;
      if (via && Math.hypot(via.x - from.x, via.z - from.z) < 25) continue;
      const next = build(via);
      if (next.room > best.room + 3) best = next;
    }
    return best.curve;
  };

  const between = ([low, high]: [number, number]) =>
    low + rand() * (high - low);

  // 立って見ていた所から、途中の絵に引かれながら作品 k まで歩く道筋。
  // 通る点と、そこで見る絵（敷居では null）
  // attempt: 柱に近すぎて選び直した回数。増えるほど、寄り道を減らし、敷居をまっすぐくぐる
  const strollTo = (
    k: number,
    side: number,
    jitter: number,
    attempt: number,
  ) => {
    const w = state;
    const goal = standAt(k);
    const from = {
      x: w.x + coast(w.v.x, w.a.x, STEP_BACK_COAST_S, STEP_BACK_COAST_S).d,
      z: w.z + coast(w.v.z, w.a.z, STEP_BACK_COAST_S, STEP_BACK_COAST_S).d,
    };
    const [here, there] = [from.z, goal.at.z].map((z) => z > NEAR_SILL_Z);
    const passed = new Set([stops[w.goal].id, stops[k].id]);
    const inRoom = (next: boolean) =>
      sights.flatMap((sight) => {
        const { center, facing } = sight;
        if (center.z > NEAR_SILL_Z !== next || passed.has(sight.id)) return [];
        if (!next || !w.turned) return [sight];
        return [
          {
            ...sight,
            center: turnPoint({ ...center }),
            facing: facing + Math.PI,
          },
        ];
      });
    const boundsOf = (next: boolean): Bounds => {
      const b = roomBoundsAt(next ? TURN_CENTER_Z : 0);
      return {
        minX: b.minX + WALL_ROOM_CM,
        maxX: b.maxX - WALL_ROOM_CM,
        minZ: b.minZ + WALL_ROOM_CM,
        maxZ: b.maxZ - WALL_ROOM_CM,
      };
    };
    const glance = (
      a: Point,
      yaw: number,
      b: Point,
      toYaw: number,
      next: boolean,
      kind: typeof GAZE,
    ): Glance | null => {
      const found = findGlance(
        { from: a, yaw, to: b, toYaw, bounds: boundsOf(next), side },
        inRoom(next),
        rand,
        remembered,
      );
      if (!found) return null;
      passed.add(found.sight.id);
      // 遠くの絵には、足を止めかけず、歩きながら目をやるだけにする
      const { x, z } = found.sight.center;
      const far = smoothstep(
        ...FAR_CM,
        Math.hypot(x - found.at.x, z - found.at.z) - standOff(found.sight),
      );
      const fade = (own: number, glimpse: [number, number]) =>
        own + (between(glimpse) - own) * far;
      return {
        ...found,
        slow: fade(between(kind.slow), GLIMPSE.slow),
        dwell: fade(between(kind.dwell), GLIMPSE.dwell),
        far,
      };
    };
    const toward = (g: Glance) =>
      Math.atan2(g.sight.center.x - g.at.x, g.sight.center.z - g.at.z);
    const path: { at: Point; glance: Glance | null }[] = [];
    const add = (g: Glance | null) => {
      if (g) path.push({ at: g.at, glance: g });
      return g;
    };
    if (here === there) {
      const first = add(glance(from, w.yaw, goal.at, goal.facing, here, GAZE));
      if (
        first &&
        rand() < SECOND_SHARE &&
        Math.hypot(first.at.x - goal.at.x, first.at.z - goal.at.z) > SECOND_CM
      )
        add(
          glance(first.at, toward(first), goal.at, goal.facing, here, GLIMPSE),
        );
    } else {
      const sill = { x: 0, z: NEAR_SILL_Z };
      const across = there ? 0 : Math.PI;
      // どちらの部屋で足を止めかけるかは、毎回違う
      const early = rand() < 0.6;
      const both = rand() < BOTH_ROOMS && attempt < 3;
      if (early || both)
        add(glance(from, w.yaw, sill, across, here, early ? GAZE : GLIMPSE));
      const step = there ? SILL_STRAIGHT_CM : -SILL_STRAIGHT_CM;
      for (const dz of attempt > 5 ? [-step, step] : [0])
        path.push({ at: { x: 0, z: NEAR_SILL_Z + dz }, glance: null });
      if (!early || both || path.length < 2)
        add(
          glance(
            sill,
            across,
            goal.at,
            goal.facing,
            there,
            early ? GLIMPSE : GAZE,
          ),
        );
    }
    const curve = buildCurve({
      from,
      yaw: w.yaw,
      leave: w.yaw + Math.PI,
      to: goal.at,
      toFacing: goal.facing,
      vias: path.map((p) => p.at),
      backAway: true,
      turnSide: side,
      jitter,
    });
    if (jambRoom(curve) < STROLL_JAMB_CM) return null;
    const drift: Easing[] =
      curve.length > DRIFT.over
        ? [
            {
              at: curve.length * between(DRIFT.at),
              reach: DRIFT.reach,
              speed: between(DRIFT.speed),
            },
          ]
        : [];
    return { curve, path, drift };
  };
  type Stroll = NonNullable<ReturnType<typeof strollTo>>;

  const lingerEase = (curve: Curve): Easing => {
    const { turn, reach, speed } = LINGER_EASE;
    // 下がり終えて、歩いていく向き
    const { heading } = curve.at(Math.min(160, curve.length / 2));
    const u = smoothstep(...turn, Math.abs(wrapAngle(heading - state.yaw)));
    return {
      at: 0,
      reach: reach[0] + (reach[1] - reach[0]) * u,
      speed: speed[0] + (speed[1] - speed[0]) * u,
    };
  };

  // 寄り道する歩きの、足のゆるめ方
  const easingsOf = ({ curve, path, drift }: Stroll): Easing[] => [
    lingerEase(curve),
    ...drift,
    ...path.map(({ glance }, i) => ({
      at: curve.knots[i + 1],
      ...(glance ? { reach: GLANCE_REACH_CM, speed: glance.slow } : SILL_EASE),
    })),
  ];

  // 寄り道する歩きの、見る絵と時刻。目が先に絵へ向き、近くを通って少しするまで見ている
  const looksOf = (
    { curve, path }: Stroll,
    pace: Pace,
    linger: number,
    left: Vector3,
    goal: { at: Point; center: Vector3 },
  ) => {
    const timeAt = (d: number) => {
      let [low, high] = [0, pace.duration];
      for (let i = 0; i < 24; i++) {
        const middle = (low + high) / 2;
        if (pace.at(middle).d < d) low = middle;
        else high = middle;
      }
      return high;
    };
    const bearingTo = (center: { x: number; z: number }) => (t: number) => {
      const { x, z } = curve.at(pace.at(t).d);
      return Math.atan2(center.x - x, center.z - z);
    };
    // 頭を横へ向けて見ていたら、その向きのまま下がる
    const parting = bearingTo(left);
    const aside = wrapAngle(state.yaw - parting(0));
    const looks: Look[] = [
      {
        from: 0,
        to: linger,
        within: LINGER_WITHIN,
        lead: 0,
        bearing: (t) => parting(t) + aside,
      },
    ];
    const seen: Seen[] = [];
    let [end, angle] = [linger, state.yaw];
    const turnTime = (next: number) =>
      TURN_BASE_S + Math.abs(wrapAngle(next - angle)) / TURN_RATE;
    path.forEach(({ glance }, i) => {
      const passing = timeAt(curve.knots[i + 1]);
      if (!glance) {
        // 敷居へ歩く間は、その先の部屋を見ている
        const side = goal.at.z > NEAR_SILL_Z ? 1 : -1;
        const beyond = { x: 0, z: NEAR_SILL_Z + side * BEYOND_SILL_CM };
        const bearing = bearingTo(beyond);
        const lead = turnTime(bearing(passing));
        const from = Math.min(end + lead, passing - LOOK_S[0]);
        looks.push({ from, to: passing, lead, within: SILL_WITHIN, bearing });
        angle = bearing(passing);
        end = passing;
        return;
      }
      const bearing = bearingTo(glance.sight.center);
      let to = passing + glance.dwell;
      // 敷居をくぐる手前では、先を見ていられるように、目を離しておく
      if (path[i + 1] && !path[i + 1].glance)
        to = Math.min(
          to,
          Math.max(
            passing - LOOK_S[0],
            timeAt(curve.knots[i + 2] - SILL_AHEAD_CM) - TURN_BASE_S,
          ),
        );
      const lead = turnTime(bearing(passing));
      const from = Math.max(
        end + lead,
        to - LOOK_S[1] + glance.far * FAR_LOOK_LESS_S,
      );
      angle = bearing(to);
      end = Math.max(to, from + LOOK_S[0]);
      looks.push({ from, to: end, lead, within: LOOK_WITHIN, bearing });
      const { x, y, z } = glance.sight.center;
      seen.push({
        id: glance.sight.id,
        center: new Vector3(x, y, z),
        from,
        to: end,
      });
    });
    const seekFrom = end + turnTime(bearingTo(goal.center)(end));
    return { looks, seen, seekFrom };
  };

  // 敷居の柱や壁までの余り（cm）。離れていれば無限大
  const jambRoomAt = ({ x, z }: Point) => {
    const depth = Math.abs(z - NEAR_SILL_Z) - WALL_THICKNESS_CM / 2;
    if (depth > JAMB_ROOM_CM) return Number.POSITIVE_INFINITY;
    const across = DOORWAY.width / 2 - Math.abs(x);
    // 開口の中なら柱まで、外なら壁まで
    return across > 0 ? Math.hypot(across, Math.max(0, depth)) : depth;
  };

  // 曲線が敷居の柱や壁に一番近づく所の余り（cm）
  const jambRoom = (curve: Curve) => {
    let room = Number.POSITIVE_INFINITY;
    for (let d = 0; d <= curve.length; d += 8)
      room = Math.min(room, jambRoomAt(curve.at(d)));
    return room;
  };

  // 一周の向き direction に作品 k へ向かうとき、隣の部屋を回しておくか（部屋をまたがないなら null）
  const wantsTurned = (k: number, direction: 1 | -1) => {
    const inside = state.z > NEAR_SILL_Z;
    if (inside === inNextRoom(k)) return null;
    // 次へ: 手前の敷居から入り、奥の敷居から出る
    return inside ? direction > 0 : direction < 0;
  };

  // direct: 用があって向かうので、寄り道しない
  const depart = (
    k: number,
    direction: 1 | -1,
    pose: BodyPose,
    direct = false,
  ) => {
    const w = state;
    const fresh = !w.walking;
    if (fresh) {
      w.x = pose.position.x;
      w.z = pose.position.z;
      w.y = pose.position.y;
      w.v = { ...pose.velocity };
      w.a = { x: 0, z: 0 };
      w.yaw = wrapAngle(pose.yaw);
      w.yawRate = pose.yawRate;
      w.yawAccel = 0;
      w.pitch = pose.pitch;
      w.pitchRate = pose.pitchRate;
      w.eyeRef = ahead(w.yaw);
      // 立った姿勢から 1 歩目を踏み出す（踏み出す足は、前に止まったときの続き）
      w.phase = Math.ceil(w.phase) + FIRST_STEP_PHASE;
      out.focus.copy(pose.focus);
      out.overview = 0;
    }
    const turned = wantsTurned(k, direction);
    if (
      turned !== null &&
      turned !== w.turned &&
      !sillInView(w, w.yaw, pose.halfFov)
    )
      turnRoom();
    const leaving = fresh && !direct ? standAt(w.goal).center : null;
    const goal = standAt(k);
    const jitter = () => rand() * 2 - 1;
    const leaveJitter = (jitter() * LEAVE_JITTER_DEG * Math.PI) / 180;
    const speedJitter = jitter() * SPEED_JITTER;
    const linger = leaving ? between(LINGER_S) : 0;
    // 道筋に沿って、着くまでの速さと頭の向きを決める
    const solve = (curve: Curve, stroll: Stroll | null) => {
      const away = Math.abs(wrapAngle(curve.at(0).heading - w.yaw));
      const aside = Math.abs(
        wrapAngle(curve.at(curve.length).heading - goal.facing),
      );
      const attempt = (stretch: number, winding?: Winding) => {
        const pace = easeBends(
          buildPace(
            curve.length,
            stroll ? 0 : away,
            speedJitter,
            stroll ? stretch * STEP_BACK_SOON : stretch,
            aside,
          ),
          curve,
          stroll ? easingsOf(stroll) : [],
        );
        const gaze =
          stroll && leaving
            ? looksOf(stroll, pace, linger, leaving, goal)
            : null;
        const duration = Math.max(pace.duration, COAST_S);
        const yaw = planYaw(
          {
            length: curve.length,
            duration,
            yaw: w.yaw,
            rate: w.yawRate,
            accel: w.yawAccel,
            end: goal.facing,
            looks: gaze?.looks,
            seekFrom: gaze?.seekFrom,
            sample: (t) => {
              const { d, v } = pace.at(t);
              const { x, z, heading } = curve.at(d);
              return {
                heading,
                speed: v,
                bearing: Math.atan2(goal.center.x - x, goal.center.z - z),
                left: curve.length - d,
              };
            },
          },
          winding,
        );
        return { pace, yaw, seen: gaze?.seen ?? [] };
      };
      // 頭を回しきれないほど急になるときは、ゆっくり歩き出す
      let { pace, yaw, seen } = attempt(1);
      for (const stretch of STRETCHES) {
        if (yaw.peakRate <= EASY_RATE && yaw.peakAccel <= EASY_ACCEL) break;
        const next = attempt(stretch, yaw.winding);
        const strain = (y: YawPlan) =>
          Math.max(y.peakRate / EASY_RATE, y.peakAccel / EASY_ACCEL);
        if (strain(next.yaw) < strain(yaw)) ({ pace, yaw, seen } = next);
      }
      return { curve, pace, yaw, seen };
    };
    let best: (ReturnType<typeof solve> & { cost: number }) | null = null;
    // 寄り道する歩き。敷居の柱に近すぎる道筋や、頭が何度も左右に振れる寄り方は、選び直す
    let tries = 0;
    for (let i = 0; leaving && i < 14 && tries < MOST_TRIES; i++) {
      const stroll = strollTo(k, direction, leaveJitter, i);
      if (!stroll) continue;
      tries++;
      const found = solve(stroll.curve, stroll);
      const cost = awkwardness(found, goal.center);
      if (!best || cost < best.cost) best = { ...found, cost };
      if (cost === 0) break;
    }
    const strolling = best !== null;
    // まっすぐ向かう歩き。背中の側へ向かうときは、右回りと左回りの楽な方（一周の向きの側を選びやすくする）
    for (const side of strolling ? [] : [-direction, direction]) {
      const curve = curveTo(k, side, leaveJitter);
      const found = solve(curve, null);
      const cost = found.yaw.cost * (side === -direction ? LOOP_SIDE_BIAS : 1);
      if (!best || cost < best.cost) best = { ...found, cost };
      if (!curve.eitherSide) break;
    }
    if (!best) return;
    const duration = Math.max(best.pace.duration, COAST_S);
    plan = {
      t: 0,
      seen: best.seen,
      linger: strolling ? linger : 0,
      coastS: strolling ? STEP_BACK_COAST_S : COAST_S,
      duration,
      origin: { x: w.x, z: w.z },
      v0: w.v,
      a0: w.a,
      curve: best.curve,
      pace: best.pace,
      yaw: best.yaw,
      endYaw: goal.facing,
      y0: w.y,
      pitch0: w.pitch,
      pitchRate0: w.pitchRate,
      pitch1: goal.pitch,
      eyeRef0: w.eyeRef,
      focus0: out.focus.clone(),
      overview0: out.overview,
      roll0: w.walking
        ? (plan?.roll0 ?? 0) * (1 - rollBack(plan?.t ?? 0))
        : pose.roll,
      inward: 0,
    };
    remembered = [
      stops[k].id,
      ...best.seen.map((s) => s.id),
      stops[w.goal].id,
      ...remembered,
    ].slice(0, REMEMBER);
    w.goal = k;
    w.direction = direction;
    w.walking = true;
  };

  // 次へ（1）・戻る（-1）。同じ向きに歩いているなら、さらに先の作品へ。逆向きなら、向かっていた作品の 1 つ手前へ
  const request = (direction: 1 | -1, pose: BodyPose) =>
    depart(mod(state.goal + direction, n), direction, pose);

  // 作品 k へ。一周のうち、近い側を通る
  const goTo = (k: number, pose: BodyPose, direct = false) => {
    if (k === state.goal) return;
    const forward = mod(k - state.goal, n);
    // 隣の部屋の作品へは、手前の敷居からの近さで決める
    const list = STOP_ORDER.filter((id) => {
      const stop = stops.find((s) => s.id === id);
      return stop?.perimeter === null;
    });
    const crossing = inNextRoom(state.goal) !== inNextRoom(k);
    const inner = crossing ? (inNextRoom(k) ? k : state.goal) : -1;
    const direction: 1 | -1 = crossing
      ? list.indexOf(stops[inner].id) < list.length / 2 === inNextRoom(k)
        ? 1
        : -1
      : forward <= n / 2
        ? 1
        : -1;
    depart(k, direction, pose, direct);
  };

  const step = (dt: number) => {
    const w = state;
    if (!plan) return out;
    const p = plan;
    p.t = Math.min(p.duration, p.t + dt);
    const { t } = p;
    const done = t >= p.duration - 1e-9;

    // 位置: 今の速度を消す動き ＋ 新しい曲線を歩く動き
    const { d, v } = p.pace.at(t);
    const on = p.curve.at(d);
    const start = p.curve.at(0);
    const cx = coast(p.v0.x, p.a0.x, t, p.coastS);
    const cz = coast(p.v0.z, p.a0.z, t, p.coastS);
    w.x = p.origin.x + cx.d + on.x - start.x;
    w.z = p.origin.z + cz.d + on.z - start.z;
    const before = w.v;
    w.v = {
      x: cx.v + Math.sin(on.heading) * v,
      z: cz.v + Math.cos(on.heading) * v,
    };
    if (dt > 0)
      w.a = { x: (w.v.x - before.x) / dt, z: (w.v.z - before.z) / dt };
    const speed = Math.hypot(w.v.x, w.v.z);

    // 頭の向き
    const turn = p.yaw.at(t);
    w.yaw = turn.yaw;
    w.yawRate = turn.rate;
    w.yawAccel = turn.accel;
    const leave = smoother((t - p.linger) / PITCH_OUT_S);
    const arrive = smoother(
      (t - Math.max(0, p.duration - PITCH_IN_S)) /
        Math.min(PITCH_IN_S, p.duration),
    );
    let pitch =
      (p.pitch0 + coast(p.pitchRate0, 0, t).d) * (1 - leave) * (1 - arrive) +
      WALK_PITCH * leave * (1 - arrive) +
      p.pitch1 * arrive;
    w.looking = p.seen.find((s) => t >= s.from && t <= s.to)?.id ?? null;
    for (const { center, from, to } of p.seen) {
      const toward = Math.atan2(
        center.y - eyeY,
        Math.hypot(center.x - w.x, center.z - w.z),
      );
      pitch +=
        (toward * LOOK_PITCH_SHARE - pitch) *
        during(t, from, to, LOOK_PITCH_S) *
        (1 - arrive);
    }
    if (dt > 0) w.pitchRate = (pitch - w.pitch) / dt;
    w.pitch = pitch;

    // 体の動き: 立ち足の上を重心が越えていく（lib/tour/gait.ts）。その場で回っている間も足は踏み替える
    const phaseBefore = w.phase;
    const pivot = turnSteps(w.yawRate);
    w.phase = Math.max(advanceGait(w.phase, speed, dt), w.phase + pivot * dt);
    const gait = gaitPose(
      w.phase,
      Math.max(
        speed,
        TURN_SWAY_SPEED * smoothstep(0, 1, pivot / TURN_SWAY_STEPS),
      ),
    );
    out.footfall = heelLanded(phaseBefore, w.phase)
      ? footfallForce(speed, w.yawRate)
      : null;
    const moving = speed > 1e-3 ? 1 / speed : 0;
    const fx = w.v.x * moving;
    const fz = w.v.z * moving;
    const swayX = fx * gait.forward - fz * gait.right;
    const swayZ = fz * gait.forward + fx * gait.right;
    w.y = eyeY + (p.y0 - eyeY) * (1 - smoother(t / HEIGHT_S));
    // 頭を回した分だけ、目の位置が首の軸のまわりを動く。立ち止まるまでに、その作品の正面の位置に合わせる
    const settle = smoother(t / p.duration);
    const facing = ahead(p.endYaw);
    w.eyeRef = {
      x: p.eyeRef0.x + (facing.x - p.eyeRef0.x) * settle,
      z: p.eyeRef0.z + (facing.z - p.eyeRef0.z) * settle,
    };
    const [eyeX, eyeZ] = eyeShift(w.eyeRef, w.yaw);
    out.position.set(w.x + swayX + eyeX, w.y + gait.up, w.z + swayZ + eyeZ);
    // 揺れの分は、目が見ている物に留まるように打ち消す
    const right = -Math.cos(w.yaw) * swayX + Math.sin(w.yaw) * swayZ;
    out.yaw = w.yaw + (STEADY_SHARE * right) / STEADY_CM;
    out.pitch = w.pitch - (STEADY_SHARE * gait.up) / STEADY_CM;
    out.roll =
      (gait.roll * Math.PI) / 180 +
      bank(speed, w.yawRate) +
      p.roll0 * (1 - rollBack(t));

    // ピント: 見ていた絵 → 進む先 → 行く先の絵
    const left = Math.hypot(w.x - on.x, w.z - on.z) + p.curve.length - d;
    const goal = standAt(w.goal);
    const look = ahead(w.yaw);
    const outward = smoother((t - p.linger) / FOCUS_OUT_S);
    // 行く先の絵が画面の真ん中に寄るまでは、ピントを移さない
    const aside = Math.abs(
      wrapAngle(Math.atan2(goal.center.x - w.x, goal.center.z - w.z) - w.yaw),
    );
    // 一度移し始めたら、戻さない
    p.inward = Math.max(
      p.inward,
      (1 - smoothstep(FOCUS_IN_CM[1], FOCUS_IN_CM[0], left)) *
        (1 - smoothstep(FOCUS_ASIDE[0], FOCUS_ASIDE[1], aside)),
    );
    const { inward } = p;
    out.focus
      .set(w.x + look.x * FOCUS_AHEAD_CM, eyeY, w.z + look.z * FOCUS_AHEAD_CM)
      .lerp(p.focus0, 1 - outward);
    out.overview = (p.overview0 + (1 - p.overview0) * outward) * (1 - inward);
    for (const { center, from, to } of p.seen) {
      const share = during(t, from, to, LOOK_FOCUS_S);
      out.focus.lerp(center, share);
      out.overview *= 1 - LOOK_FOCUS_SHARE * share;
    }
    out.focus.lerp(goal.center, inward);
    out.progress = d / Math.max(1e-6, p.curve.length);
    out.approaching = left < AWAKE_WITHIN_CM ? w.goal : -1;
    out.arrived = null;

    if (done) {
      // 着いた。作品の前では、隣の部屋はいつも元の向き（どの敷居も画面に入らない）
      plan = null;
      w.walking = false;
      w.v = { x: 0, z: 0 };
      w.a = { x: 0, z: 0 };
      if (inNextRoom(w.goal) && w.turned) {
        out.position.set(w.x, out.position.y, w.z);
        turnRoom();
        out.position.set(w.x, out.position.y, w.z);
        out.yaw = w.yaw;
      }
      out.focus.copy(standAt(w.goal).center);
      out.overview = 0;
      out.progress = 1;
      out.approaching = w.goal;
      out.arrived = w.goal;
    }
    return out;
  };

  return { state, request, goTo, step, standAt };
}
