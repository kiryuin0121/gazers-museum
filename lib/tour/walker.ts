import { Vector3 } from "three/webgpu";
import {
  DOORWAY,
  FLOOR_Y,
  STOP_ORDER,
  VIEWER_EYE_HEIGHT_CM,
  WALL_THICKNESS_CM,
} from "@/lib/galleryRoom";
import { FAR_SILL_Z, NEAR_SILL_Z, TURN_CENTER_Z } from "@/lib/nextRoom";
import { advanceGait, footfallForce, gaitPose, heelLanded } from "./gait";
import { bank, eyeShift, turnSteps } from "./head";
import { mod, smoothstep, wrapAngle } from "./motion";
import {
  buildCurve,
  buildPace,
  COAST_S,
  type Curve,
  coast,
  easeBends,
  type Pace,
  type Point,
  planYaw,
  smoother,
  type Winding,
  type YawPlan,
} from "./plan";
import type { TourStop } from "./stops";

// 作品から作品へ歩く人（描画に依存しない。tools/tour/check.ts で全経路を検査する）。
// 動きの計画は lib/tour/plan.ts、画面に出すのは components/canvas/TourCamera.tsx。
//
// 行く先へは、間の作品の前を通らずにまっすぐ歩く。間にある敷居は多くても 1 つ。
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
const JAMB_ROOM_CM = 42;
// 敷居が画面に入っているかの判定の余裕（ラジアン）
const DOOR_MARGIN = 0.07;
// 無理なく頭を回せる速さ（ラジアン/秒）と変わり方（ラジアン/秒²）。超えるときに試す、歩き出しの遅さ
const EASY_RATE = (74 * Math.PI) / 180;
const EASY_ACCEL = (290 * Math.PI) / 180;
const STRETCHES = [1.25, 1.6, 2.1, 2.8];
// 絵に背を向ける側が 2 通りあるとき、一周の向きの側を選びやすくする割合
const LOOP_SIDE_BIAS = 0.9;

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

type Plan = {
  t: number;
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
const negate = (p: Point): Point => ({ x: -p.x, z: -p.z });
const ahead = (yaw: number): Point => ({ x: Math.sin(yaw), z: Math.cos(yaw) });

export function createWalker(
  stops: TourStop[],
  initialStop: number,
  rand: () => number = Math.random,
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
    // 歩数（lib/tour/gait.ts）
    phase: 0,
  };
  let plan: Plan | null = null;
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

  // 今の位置から作品 k まで、一周の向き direction の側を通る曲線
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
        via,
        turnSide,
        jitter,
      });
      return { curve, room: jambRoom(curve) };
    };
    // 敷居のすぐそばで行く先が変わったときは、柱に近づかない通り方を選ぶ（中央 → そのまま → 敷居の手前か先の点）
    const side = goal.at.z > NEAR_SILL_Z ? 1 : -1;
    const vias = [
      ...(crosses && Math.abs(from.z - NEAR_SILL_Z) > ON_SILL_CM
        ? [{ x: 0, z: NEAR_SILL_Z }]
        : [null]),
      ...[60, 100].map((d) => ({ x: from.x * 0.5, z: NEAR_SILL_Z + side * d })),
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

  // 曲線が敷居の柱や壁に一番近づく所の余り（cm）
  const jambRoom = (curve: Curve) => {
    let room = Number.POSITIVE_INFINITY;
    for (let d = 0; d <= curve.length; d += 8) {
      const { x, z } = curve.at(d);
      const depth = Math.abs(z - NEAR_SILL_Z) - WALL_THICKNESS_CM / 2;
      if (depth > JAMB_ROOM_CM) continue;
      const across = DOORWAY.width / 2 - Math.abs(x);
      // 開口の中なら柱まで、外なら壁まで
      room = Math.min(
        room,
        across > 0 ? Math.hypot(across, Math.max(0, depth)) : depth,
      );
    }
    return room;
  };

  // 一周の向き direction に作品 k へ向かうとき、隣の部屋を回しておくか（部屋をまたがないなら null）
  const wantsTurned = (k: number, direction: 1 | -1) => {
    const inside = state.z > NEAR_SILL_Z;
    if (inside === inNextRoom(k)) return null;
    // 次へ: 手前の敷居から入り、奥の敷居から出る
    return inside ? direction > 0 : direction < 0;
  };

  const depart = (k: number, direction: 1 | -1, pose: BodyPose) => {
    const w = state;
    if (!w.walking) {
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
    const goal = standAt(k);
    const jitter = () => rand() * 2 - 1;
    const leaveJitter = (jitter() * LEAVE_JITTER_DEG * Math.PI) / 180;
    const speedJitter = jitter() * SPEED_JITTER;
    let best: { curve: Curve; pace: Pace; yaw: YawPlan; cost: number } | null =
      null;
    // 背中の側へ向かうときは、右回りと左回りの楽な方（一周の向きの側を選びやすくする）
    for (const side of [-direction, direction]) {
      const curve = curveTo(k, side, leaveJitter);
      const away = Math.abs(wrapAngle(curve.at(0).heading - w.yaw));
      const aside = Math.abs(
        wrapAngle(curve.at(curve.length).heading - goal.facing),
      );
      const attempt = (stretch: number, winding?: Winding) => {
        const pace = easeBends(
          buildPace(curve.length, away, speedJitter, stretch, aside),
          curve,
        );
        const duration = Math.max(pace.duration, COAST_S);
        const yaw = planYaw(
          {
            length: curve.length,
            duration,
            yaw: w.yaw,
            rate: w.yawRate,
            accel: w.yawAccel,
            end: goal.facing,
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
        return { pace, yaw };
      };
      // 頭を回しきれないほど急になるときは、ゆっくり歩き出す
      let { pace, yaw } = attempt(1);
      for (const stretch of STRETCHES) {
        if (yaw.peakRate <= EASY_RATE && yaw.peakAccel <= EASY_ACCEL) break;
        const next = attempt(stretch, yaw.winding);
        const strain = (y: YawPlan) =>
          Math.max(y.peakRate / EASY_RATE, y.peakAccel / EASY_ACCEL);
        if (strain(next.yaw) < strain(yaw)) ({ pace, yaw } = next);
      }
      const cost = yaw.cost * (side === -direction ? LOOP_SIDE_BIAS : 1);
      if (!best || cost < best.cost) best = { curve, pace, yaw, cost };
      if (!curve.eitherSide) break;
    }
    if (!best) return;
    const duration = Math.max(best.pace.duration, COAST_S);
    plan = {
      t: 0,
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
    w.goal = k;
    w.direction = direction;
    w.walking = true;
  };

  // 次へ（1）・戻る（-1）。同じ向きに歩いているなら、さらに先の作品へ。逆向きなら、向かっていた作品の 1 つ手前へ
  const request = (direction: 1 | -1, pose: BodyPose) =>
    depart(mod(state.goal + direction, n), direction, pose);

  // 作品 k へ。一周のうち、近い側を通る
  const goTo = (k: number, pose: BodyPose) => {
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
    depart(k, direction, pose);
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
    const cx = coast(p.v0.x, p.a0.x, t);
    const cz = coast(p.v0.z, p.a0.z, t);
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
    const leave = smoother(t / PITCH_OUT_S);
    const arrive = smoother(
      (t - Math.max(0, p.duration - PITCH_IN_S)) /
        Math.min(PITCH_IN_S, p.duration),
    );
    const pitch =
      (p.pitch0 + coast(p.pitchRate0, 0, t).d) * (1 - leave) * (1 - arrive) +
      WALK_PITCH * leave * (1 - arrive) +
      p.pitch1 * arrive;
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
    const outward = smoother(t / FOCUS_OUT_S);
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
      .lerp(p.focus0, 1 - outward)
      .lerp(goal.center, inward);
    out.overview = (p.overview0 + (1 - p.overview0) * outward) * (1 - inward);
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
