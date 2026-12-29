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
import { mod, smoothstep, springStep, wrapAngle } from "./motion";
import { type Point, planWalk, type Walk } from "./person";
import { PAINTING_FADE_CM } from "./runtime";
import type { TourStop } from "./stops";

// 作品から作品へ歩く人（描画に依存しない。tools/tour/check.ts で全経路を検査する）。
// 道筋と頭の向きは、行く先を大まかにしか知らない人の動きから出す（lib/tour/person.ts）。
// ここでは、部屋のつながりと、歩みの揺れ・目の高さ・ピントを足して、カメラの動きにする（components/canvas/TourCamera.tsx）。
//
// 間にある敷居は多くても 1 つ。隣の部屋の 2 つの敷居は、部屋の真ん中を軸に 180° 回すとどちらも展示室の入口に
// 重なる（lib/nextRoom.ts）。一周の向きに合う側の敷居を使うために、どの敷居も画面に入っていないときに、
// 隣の部屋（と、中にいれば見る人）を回す

// 頭の上下（ラジアン）: 行く先を探して歩く間は、数歩先の床へ目を落とす。遠くの絵を見つけたら、顔を上げる
const SEARCH_PITCH = (-4.5 * Math.PI) / 180;
const WALK_PITCH = (-1.2 * Math.PI) / 180;
// 頭を上げ下げする速さ（臨界減衰のばね、1 秒あたり）と、着く前に絵の高さへ合わせる時間（秒）
const PITCH_OMEGA = 2.4;
const PITCH_IN_S = 2.6;
// 目の高さを、立った高さへ戻す時間（秒）
const HEIGHT_S = 1.2;
// 歩き出しの歩の進み: 両足で立った所から踏み出し、最初のかかとが着くまで
const FIRST_STEP_PHASE = 0.4;
// その場で踏み替えるときの体の揺れを、歩く速さに直した値（cm/s。1 秒に 1.5 歩踏み替えるとき）
const TURN_SWAY_SPEED = 48;
const TURN_SWAY_STEPS = 1.5;
// 1 歩ごとの、揺れの大きさのばらつき（人の歩みは左右で同じにならない）
const STEP_UNEVEN = 0.22;
// 体が揺れても、この距離（cm）の物が画面で動かないように、目がこの割合だけ打ち消す（前庭動眼反射）
const STEADY_CM = 350;
const STEADY_SHARE = 0.85;
// ピント。歩く人の目は、一歩先の何も無い所にある（壁の絵は、どれもぼけている）。
// 隣の部屋へ行くときは、見つけた出入り口に合い、行く先の絵が目に入ると、その絵に合う
const AHEAD_CM = 140;
const AHEAD_DOWN_CM = 25;
const FOCUS_OUT_S = 0.9;
const FOCUS_IN_S = 1;
// 出入り口は、この距離（cm）まで近づくと見なくなる（向こうの部屋へ目が移る）。
// 目を向けている範囲は、開口と、隣の絵の手前の壁まで（絵にかかると、絵の片側だけがくっきりする）。部屋の中の cm。
// 出入り口は縦に長いので、横にだけ測る（丸く測ると、両脇の壁紙が半円形に浮く）
const DOOR_WITHIN_CM: [number, number] = [50, 120];
const DOOR_RADIUS_CM = 90;
const DOOR_FADE_CM = 75;
// 目が動き出す、次の作品までの残りの距離（cm）
const AWAKE_WITHIN_CM = 300;
// 敷居の上に居るとみなす距離（cm）
const ON_SILL_CM = 60;
// 敷居からこの距離（cm）の内で引き返すときは、開口をまっすぐ抜けてから曲がる
const NEAR_JAMB_CM = 90;
// 敷居が画面に入っているかの判定の余裕（ラジアン）
const DOOR_MARGIN = 0.07;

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
  walk: Walk;
  endYaw: number;
  y0: number;
  eyeRef0: Point;
  focus0: Vector3;
  // 歩き出したときに、見つめていた割合
  regard0: number;
  roll0: number;
};

const smoother = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (10 - 15 * t + 6 * t * t);
};
// 目に入った物へピントが合う進み方。始めに大きく近づき、ゆっくり合いきる
// （始めと終わりを同じようにゆっくりにすると、しばらくぼけたまま、最後に急に合って見える）
const settleOn = (x: number) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;
const turnPoint = <T extends Point>(p: T): T => {
  p.x = -p.x;
  p.z = 2 * TURN_CENTER_Z - p.z;
  return p;
};
// 立っていたときの頭の傾きを戻した割合
const rollBack = (t: number) => smoother(t / HEIGHT_S);
// k 歩目の揺れの大きさ（歩ごとに決まった値）
const stepSize = (k: number) => {
  const noise = Math.sin(k * 127.1 + 11.7) * 43758.5453;
  return 1 + STEP_UNEVEN * (2 * (noise - Math.floor(noise)) - 1);
};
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
    // 進む向きの変わる速さ
    turn: 0,
    yaw: 0,
    yawRate: 0,
    pitch: 0,
    pitchRate: 0,
    y: eyeY,
    eyeRef: { x: 0, z: 0 },
    // 行く先の絵が目に入っているか
    noticed: false,
    // 歩数（lib/tour/gait.ts）
    phase: 0,
  };
  let plan: Plan | null = null;
  const doorCenter = new Vector3();
  // 1 フレーム分の結果（部屋の座標）
  const out = {
    position: new Vector3(),
    yaw: 0,
    pitch: 0,
    roll: 0,
    focus: new Vector3(),
    // 見つめている物: 中心、額縁の角までの距離（cm）、見つめている割合（0: 何も見ていない）
    regard: {
      center: new Vector3(),
      radiusCm: 0,
      fadeCm: 0,
      tall: false,
      share: 0,
    },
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

  const regardStop = (k: number, share: number) => {
    out.regard.center.copy(standAt(k).center);
    out.regard.radiusCm = stops[k].radiusCm;
    out.regard.fadeCm = PAINTING_FADE_CM;
    out.regard.tall = false;
    out.regard.share = share;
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
    w.eyeRef = negate(w.eyeRef);
    w.yaw = wrapAngle(w.yaw + Math.PI);
    turnPoint(out.focus);
    turnPoint(out.regard.center);
  };

  // 敷居の柱や、部屋の壁までの余り（cm）
  const clearance = ({ x, z }: Point) => {
    const depth = Math.abs(z - NEAR_SILL_Z) - WALL_THICKNESS_CM / 2;
    const across = DOORWAY.width / 2 - Math.abs(x);
    // 開口の中なら柱まで、外なら壁まで
    const jamb = across > 0 ? Math.hypot(across, Math.max(0, depth)) : depth;
    const b = roomBoundsAt(z);
    return Math.min(
      jamb,
      x - b.minX,
      b.maxX - x,
      // 手前の壁は、敷居の判定で見ている
      z > NEAR_SILL_Z ? b.maxZ - z : z - b.minZ,
    );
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
      w.turn = 0;
      w.yaw = wrapAngle(pose.yaw);
      w.yawRate = pose.yawRate;
      w.pitch = pose.pitch;
      w.pitchRate = pose.pitchRate;
      w.eyeRef = ahead(w.yaw);
      // 立った姿勢から 1 歩目を踏み出す（踏み出す足は、前に止まったときの続き）
      w.phase = Math.ceil(w.phase) + FIRST_STEP_PHASE;
      out.focus.copy(pose.focus);
      regardStop(w.goal, 1);
    }
    const turned = wantsTurned(k, direction);
    if (
      turned !== null &&
      turned !== w.turned &&
      !sillInView(w, w.yaw, pose.halfFov)
    )
      turnRoom();
    const goal = standAt(k);
    const inside = w.z > NEAR_SILL_Z;
    const toInside = goal.at.z > NEAR_SILL_Z;
    // 開口の中に居るときも、柱の角を斜めに切らないように、まずまっすぐ抜ける
    const throughSill =
      inside !== toInside || Math.abs(w.z - NEAR_SILL_Z) < NEAR_JAMB_CM;
    const walk = planWalk(
      {
        body: {
          x: w.x,
          z: w.z,
          vx: w.v.x,
          vz: w.v.z,
          turn: w.turn,
          yaw: w.yaw,
          rate: w.yawRate,
        },
        sill: throughSill ? { z: NEAR_SILL_Z, dir: toInside ? 1 : -1 } : null,
        goal: { stand: goal.at, center: goal.center, facing: goal.facing },
        // 一周の向きに合う側へ振り向きやすい（壁を向いて右へ回るのが「次へ」）
        side: direction > 0 ? -1 : 1,
        clearance,
      },
      rand,
    );
    plan = {
      t: 0,
      walk,
      endYaw: goal.facing,
      y0: w.y,
      eyeRef0: w.eyeRef,
      focus0: out.focus.clone(),
      regard0: out.regard.share,
      roll0: w.walking
        ? (plan?.roll0 ?? 0) * (1 - rollBack(plan?.t ?? 0))
        : pose.roll,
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
    const { walk } = p;
    p.t = Math.min(walk.duration, p.t + dt);
    const { t } = p;
    const done = t >= walk.duration - 1e-9;

    const now = walk.at(t);
    w.x = now.x;
    w.z = now.z;
    w.v = { x: now.vx, z: now.vz };
    w.turn = now.turn;
    w.yaw = now.yaw;
    w.yawRate = now.rate;
    w.noticed = t >= walk.noticeAt;
    const { speed } = now;
    const goal = standAt(w.goal);

    // 頭の上下
    const level =
      t < walk.leaveAt ? w.pitch : w.noticed ? WALK_PITCH : SEARCH_PITCH;
    const tilt = springStep(w.pitch, w.pitchRate, level, PITCH_OMEGA, dt);
    const settleIn = Math.min(PITCH_IN_S, walk.duration);
    const rest = Math.max(1e-6, walk.duration - t);
    if (rest < settleIn) {
      // 残りの時間で、絵の高さへなめらかに着く
      const pull = 1 - Math.exp((-3.2 * dt) / rest);
      tilt.x += (goal.pitch - tilt.x) * pull;
    }
    if (dt > 0) w.pitchRate = (tilt.x - w.pitch) / dt;
    w.pitch = done ? goal.pitch : tilt.x;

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
    // 揺れの大きさは、1 歩ごとに少し違う
    const k = Math.floor(w.phase);
    const size = stepSize(k);
    const lift = size + (stepSize(k + 1) - size) * (w.phase - k);
    const swayX = fx * gait.forward - fz * gait.right * size;
    const swayZ = fz * gait.forward + fx * gait.right * size;
    w.y = eyeY + (p.y0 - eyeY) * (1 - smoother(t / HEIGHT_S));
    // 頭を回した分だけ、目の位置が首の軸のまわりを動く。立ち止まるまでに、その作品の正面の位置に合わせる
    const settle = smoother(t / walk.duration);
    const facing = ahead(p.endYaw);
    w.eyeRef = {
      x: p.eyeRef0.x + (facing.x - p.eyeRef0.x) * settle,
      z: p.eyeRef0.z + (facing.z - p.eyeRef0.z) * settle,
    };
    const [eyeX, eyeZ] = eyeShift(w.eyeRef, w.yaw);
    out.position.set(
      w.x + swayX + eyeX,
      w.y + gait.up * lift,
      w.z + swayZ + eyeZ,
    );
    // 揺れの分は、目が見ている物に留まるように打ち消す
    const right = -Math.cos(w.yaw) * swayX + Math.sin(w.yaw) * swayZ;
    out.yaw = w.yaw + (STEADY_SHARE * right) / STEADY_CM;
    out.pitch = w.pitch - (STEADY_SHARE * gait.up * lift) / STEADY_CM;
    out.roll =
      (gait.roll * size * Math.PI) / 180 +
      bank(speed, w.yawRate) +
      p.roll0 * (1 - rollBack(t));

    // ピント: 見ていた絵 → 一歩先 → （出入り口）→ 行く先の絵
    const look = ahead(w.yaw);
    const since = (t - walk.leaveAt) / FOCUS_OUT_S;
    const away = smoother(since);
    // 前の絵から目が離れきるまでは、次の物へ合い始めない（行く先が始めから見えていると、
    // 前の絵がまだ目の前にあるうちに注目先が切り替わり、ぼけが跳ねる）
    const freed = smoother((since - 0.45) / 0.55);
    const found = settleOn((t - walk.noticeAt) / FOCUS_IN_S) * freed;
    out.focus
      .set(
        w.x + look.x * AHEAD_CM,
        eyeY - AHEAD_DOWN_CM,
        w.z + look.z * AHEAD_CM,
      )
      .lerp(p.focus0, 1 - away);
    let door = 0;
    if (walk.door) {
      door =
        freed *
        settleOn((t - walk.door.from) / FOCUS_IN_S) *
        (1 - smoother((t - walk.door.to) / FOCUS_IN_S)) *
        smoothstep(...DOOR_WITHIN_CM, Math.hypot(w.x, w.z - NEAR_SILL_Z));
      doorCenter.set(0, eyeY, NEAR_SILL_Z);
      out.focus.lerp(doorCenter, door);
    }
    out.focus.lerp(goal.center, found);
    // 前の絵を見ていた分が消えてから、次の物へ移る
    const leaving = p.regard0 * (1 - smoother(since / 0.55));
    const passing = door * (1 - found);
    if (found > leaving && found >= passing) regardStop(w.goal, found);
    else if (passing > leaving) {
      out.regard.center.copy(doorCenter);
      out.regard.radiusCm = DOOR_RADIUS_CM;
      out.regard.fadeCm = DOOR_FADE_CM;
      out.regard.tall = true;
      out.regard.share = passing;
    } else out.regard.share = leaving;
    const left = Math.hypot(goal.at.x - w.x, goal.at.z - w.z);
    out.progress = t / walk.duration;
    out.approaching = left < AWAKE_WITHIN_CM && w.noticed ? w.goal : -1;
    out.arrived = null;

    if (done) {
      // 着いた。作品の前では、隣の部屋はいつも元の向き（どの敷居も画面に入らない）
      plan = null;
      w.walking = false;
      w.v = { x: 0, z: 0 };
      w.turn = 0;
      if (inNextRoom(w.goal) && w.turned) {
        out.position.set(w.x, out.position.y, w.z);
        turnRoom();
        out.position.set(w.x, out.position.y, w.z);
        out.yaw = w.yaw;
      }
      out.focus.copy(standAt(w.goal).center);
      regardStop(w.goal, 1);
      out.progress = 1;
      out.approaching = w.goal;
      out.arrived = w.goal;
    }
    return out;
  };

  return { state, request, goTo, step, standAt };
}
