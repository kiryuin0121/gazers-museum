import { Vector3 } from "three/webgpu";
import { DOORWAY, FLOOR_Y, VIEWER_EYE_HEIGHT_CM } from "@/lib/galleryRoom";
import { FAR_SILL_Z, NEAR_SILL_Z } from "@/lib/nextRoom";
import { advanceGait, footfallForce, gaitPose, heelLanded } from "./gait";
import {
  backdropAhead,
  CLEAR_ANGLE,
  doorAhead,
  eyeYaw,
  FOCUS_RATE,
  noticed,
  type Sight,
  sightFrom,
  wallDistance,
} from "./gaze";
import { advanceHead, bank, eyeShift, type HeadTurn, turnSteps } from "./head";
import { planHeading } from "./heading";
import { AHEAD_CM, createTourLook } from "./look";
import { mod, smoothstep, springStep, wrapAngle } from "./motion";
import { buildTourPath, turnPoint } from "./path";
import { planRoute, type Route } from "./route";
import type { TourStop } from "./stops";

// 作品から作品へ歩く視点の計算（描画に依存しない。tools/tour/ で、画面を使わずに調べられる）。
// 一周の道筋（lib/tour/path.ts）に沿って歩く。計算は途中で回らない一続きの座標で行い、最後に部屋の座標に直す
// - 加速・減速のある歩き。止まる位置にぴったり止まる
// - 見る点を体より先に進め（lib/tour/look.ts）、歩き出すときに、着くまでの頭の向きを決める（lib/tour/heading.ts）。
//   頭は、体ごと向きを変えるときの速さで追う（lib/tour/head.ts）
// - 頭は上下に振らない。目の高さから次の絵の高さへ、着くまでにゆっくり移すだけ
// - ピントは、いま視線が当たっている所に合わせる（lib/tour/gaze.ts）
// - 毎回の揺らぎは、道筋の横のずれ、速さ、視線の先行だけ
// - 移動中にもう一度「次へ」で止まらずその先へ。逆向きなら、振り返って戻る

const { PI } = Math;
const rad = PI / 180;

// 歩く速さ（cm/s）と、加速・減速の強さ（cm/s²）
const WALK_SPEED = 80;
const ACCEL = 45;
// 止まるとき: 最後の 2〜3 歩で体重を受け止め、速さがなめらかに 0 になる（平均の減速、cm/s²）
const DECEL = 28;
// 加速の変わり方をならす（1 秒あたり。急に踏み出さない）
const ACCEL_SMOOTH = 5;
// 毎回の揺らぎ: 速さ ±8%、道筋の横のずれ ±25cm、視線の先行 ±15%
const SPEED_JITTER = 0.08;
const LATERAL_CM = 25;
const LEAD_JITTER = 0.15;
// 見る点を、体の位置より先に進める長さ（cm）
const LOOK_LEAD_CM = 150;
// 頭の向きの計画（lib/tour/heading.ts）の点の間隔（cm）
const PLAN_STEP_CM = 5;
// 歩いている間、進む向きを視線に混ぜる割合（最大）
// （0.3 だと、壁を見たまま 65° ずれた向きへ普段の速さで進み、横歩きに見えた。2026-12-29）
const HEADING_MIX = 0.6;
// 上下の向きは、歩き出したときの角度から、着く作品を見る角度へ、歩く間に 1 回だけ移す。
// 途中で上や下を向く動きは入れない（2026-12-30 に不合格）。始めの動きを受け継ぐ速さ（1 秒あたり）
const PITCH_OMEGA = 4;
// 歩き出し: 先に頭と体を行く先へ向け、それから歩き出す。体重を前へ移して速さを上げ始める時刻と、普通に踏み出せる時刻（秒）
const SET_OFF_S: [number, number] = [0.12, 1.05];
// 歩き出す前に、行く先へ向き始めて、向きの計画をそのまま追うようになるまでの時間（秒）
const TURN_LOOK_S = 0.9;
// 歩き出しの歩の進み: 両足で立った所から踏み出し、最初のかかとが着くまで
const FIRST_STEP_PHASE = 0.4;
// 敷居へ向かうときと、引き返すとき: 足を踏み替えて体を回しながら、もう歩き出している。
// 歩く速さは、頭の向きと進む向きのずれで決める。体重を移し始める時刻と、踏み出せる時刻（秒）
const TURN_SET_OFF_S: [number, number] = [0.15, 1.1];
// 普段の速さで歩けるずれと、横や後ろへの小さな歩でしか進めないずれ（ラジアン）、そのときの速さの割合
const TURN_ALIGNED: [number, number] = [25 * rad, 78 * rad];
const TURN_STEP_PACE = 0.3;
// 絵を見ながら横へ歩くときに、遅くなり始めるずれと、遅くなりきるずれ（ラジアン）、遅くなる割合
const SIDEWAYS: [number, number] = [35 * rad, 82 * rad];
const SIDEWAYS_SLOW = 0.6;
// 歩き出しから効かせ始める・効かせきる時間（秒）。遅く効かせると、一度速まってから落ち、足が止まって見える
const SIDEWAYS_FROM_S: [number, number] = [0.2, 0.8];
// 行く先の作品が一度この角度（ラジアン）の内に入ったら、着くまで見失わない（stops.ts の holdAngle）。
// 進む向きを優先すると、見つけた絵が画面の端で切れ、着く間際に大きく向き直ることになる。
// 見つけたときの角度から holdAngle までは、この距離（cm）を歩く間に寄せる
const FOUND_GOAL = 24 * rad;
// 縦長の画面では、見えてから寄せ始めたのでは間に合わないので、この分（ラジアン）だけ早く見つける
const FOUND_WIDER = 12 * rad;
const HOLD_IN_CM = 150;
// 頭が、決めた向きに遅れて付いていく時間（秒）と、縦長の画面とみなす、視線の上限の角度（ラジアン。stops.ts の gazeAngle）
const HEAD_LAG_S = 0.3;
const NARROW_VIEW: [number, number] = [10 * rad, 16 * rad];
// 頭の向きからこの角度（ラジアン）の内に行く先の作品が入ると、目を移し始める。移す速さ（1 秒あたり）
const SPOT_GOAL: [number, number] = [26 * rad, 44 * rad];
const ON_GOAL_RATE = 4;
// 敷居の開口越しに、作品がほぼ全部見える幅（開口の中心から、cm）
const SEEN_THROUGH_CM = DOORWAY.width / 2 - 20;
// その場で踏み替えるときの体の揺れを、歩く速さに直した値（cm/s。1 秒に 1.5 歩踏み替えるとき）
const TURN_SWAY_SPEED = 48;
const TURN_SWAY_STEPS = 1.5;
// 目の位置の基準を、立ち止まる向きへ移す区間の長さ（着くまでの残り、cm）。
// 時間で追うと、始めた所で速度が段になり、体が一瞬横へ滑って見えた（2026-12-30）
const EYE_REF_WITHIN_CM = 450;
// 曲がりを見る先の距離、普段の速さで回れる半径、止まる作品の手前で見るのをやめる距離（cm）
const BEND_AHEAD_CM = 24;
const BEND_RADIUS_CM = 130;
const BEND_FROM_TARGET_CM = 200;
// 曲がりきれる速さ（lib/tour/route.ts）を、これだけ先の所で見る（秒。速さは少し遅れて変わる）
const PACE_AHEAD_S = 0.35;
// 目が動き出す、次の作品までの残りの距離（cm）
const AWAKE_WITHIN_CM = 300;
// 歩く線に沿わない勢い（近寄る途中や、引き返すときの横への流れ）を消す時間（秒）: 最短と、速さ（cm/s）あたり
const CARRY_S = 0.8;
const CARRY_S_PER_SPEED = 0.03;
// 敷居へ向かう間は、出入り口の向こうと、その周りの壁の両方を鮮明に見せる（PEER_AT は 2 つの間のピントの位置）。
// 向こうだけに合わせると鮮明な所が小さな出入り口の中だけになり、壁だけに合わせると行く先がぼける。
// 近づくと、向こうの部屋だけに目を移す: 移し始める・移し終える、敷居までの距離（cm）
const PEER_AT = 0.4;
const PEER_IN_CM: [number, number] = [420, 250];
// 視線が出入り口に入ったとき、向こうの部屋へ合わせていく速さ（1 秒あたり）
const BEYOND_RATE = 6;
// 近くの絵へ目を留める速さ（1 秒あたり）
const PICTURE_RATE = 13;
// 鮮明に見える広さが変わる速さ（1 秒あたり）
const CLEAR_RATE = 5;

// 隣の部屋を回してよいのは、敷居が画面に入っていないとき（視線からこの角度の外。ラジアン）。
// 敷居の手前のこの距離（cm）までに回せなければ、そこで回す
const SILL_UNSEEN = 58 * rad;
const TURN_ROOM_BY_CM = 110;
// 隣の部屋の作品の前では、部屋をいつもの向きにしておく。戻し始める、着くまでの残りの距離（cm）
const SETTLE_ROOM_CM = 60;
// 2 枚の間を歩いているとみなす、敷居からの距離（cm。敷居の上で引き返したときは、部屋を回さない）
const BESIDE_FROM_SILL_CM = 200;

// 距離の逆数 from を to へ割合 k だけ寄せる。差ではなく比で寄せる（近い壁から遠い部屋へ目を移すとき、
// 差で寄せると、着く間際だけ極端に遅くなり、画面全体がぼけたままになる）
const approach = (from: number, to: number, k: number) =>
  from * (to / from) ** k;

type Point = { x: number; z: number };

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
};

export function createWalker(
  stops: TourStop[],
  initialStop: number,
  // 壁の絵（視線の近くにある絵に、目を留める）
  sights: Sight[],
  rand: () => number = Math.random,
) {
  const eyeY = FLOOR_Y + VIEWER_EYE_HEIGHT_CM;
  const n = stops.length;
  const path = buildTourPath(stops);
  const lookAt = createTourLook(stops, path);
  const { stopS, length } = path;

  const w = {
    walking: false,
    // 一周の道筋の上の位置（弧長、cm）と、行く先
    s: stopS[initialStop],
    target: stopS[initialStop],
    // 今歩いている線（lib/tour/route.ts）と、その上の位置（cm）、速さ、加速
    route: null as Route | null,
    d: 0,
    v: 0,
    a: 0,
    speed: WALK_SPEED,
    lead: LOOK_LEAD_CM,
    // 作品と作品の間ごとの、道筋の横のずれ（cm）
    lateral: stops.map(() => 0),
    pitch: 0,
    pitchRate: 0,
    // 目の位置の弧（lib/tour/head.ts）の基準にする頭の向き（床の上のベクトル）
    eyeRef: { x: 0, z: 0 },
    // 線を引いたときの、その値
    eyeFrom: { x: 0, z: 0 },
    // 体の位置（揺れと、頭を回した分を含まない。一続きの座標）と、その速度
    point: new Vector3(),
    velocity: { x: 0, z: 0 },
    // 立ち止まった所から歩き出した位置（弧長）と時刻
    from: 0,
    setOffAt: Number.NEGATIVE_INFINITY,
    // 歩き出したときに持っていた、高さのずれ・傾き（消していく）
    carryY: 0,
    carryRoll: 0,
    // 線を引いた時刻に持っていた、線に沿わない速度（消していく）
    carryV: { x: 0, z: 0 },
    routeAt: 0,
    // 向きが合うまで、歩く速さを抑えている間 true。ずれは、頭の向きと進む向きの差（ラジアン）
    aligning: false,
    misaligned: PI,
    // 前のフレームにいた区間（後ろの作品の番号）
    leg: -1,
    // 一続きの座標が部屋の座標から回っているか、隣の部屋を回しているか
    turned: path.turnedAt(stopS[initialStop]),
    roomTurned: path.roomTurnedAt(stopS[initialStop]),
    // 頭の向きの計画: 線の始めから step cm ごとの角度
    plan: { step: 1, yaw: [0, 0] },
    // 線を引いたときの、頭の左右と上下の向き
    planFrom: 0,
    pitchFrom: 0,
    // 最後に歩いた向き（s が増える向きが 1）
    heading: 1,
    // 止まり始めてから: 始めの速さ、残りの距離（弧長）、かける時間、経った時間（秒）。歩いている間は null
    brake: null as { v: number; distance: number; s: number; t: number } | null,
    time: 0,
    // 歩数（lib/tour/gait.ts）
    phase: 0,
    // ピントの距離の逆数（1/cm。目の合焦は距離の逆数で変わる）
    focus: 1 / 200,
    // 出入り口の向こうまで見たときの、視線の当たる所までの距離の逆数（なめらかにした値）
    beyond: 1 / 200,
    // 鮮明に見せる奥行きの、手前と奥の距離の逆数（なめらかにした値）
    near: 1 / 200,
    far: 1 / 200,
    // 視線の近くに出入り口がある割合（0〜1、なめらかにした値）
    door: 0,
    // 行く先の作品へ目を向けている割合（0〜1、なめらかにした値）
    onGoal: 0,
    goalSpotted: -1,
    // 近くの絵を見ている割合（0〜1。残りは出入り口の向こう）
    pictures: 1,
    // 視線の周りで鮮明に見える広さ（ラジアン、なめらかにした値）
    clear: CLEAR_ANGLE,
  };
  const head: HeadTurn = { yaw: 0, rate: 0, accel: 0 };

  // 1 フレーム分の結果（部屋の座標）
  const out = {
    position: new Vector3(),
    yaw: 0,
    pitch: 0,
    roll: 0,
    // 視線が当たっている点と、その周りで鮮明に見せる広さ（cm）・その外をぼかす割合（0〜1）
    // sharp: 鮮明に見せる奥行き（目からの距離、cm。手前と奥）
    focus: new Vector3(),
    sharp: [200, 200] as [number, number],
    // 隣の部屋の奥の戸口の先を、弱いぼけで見せる距離（cm）と割合（lib/tour/gaze.ts の rangeBehind）
    backdrop: { distance: 200, weight: 0 },
    clearCm: 100,
    around: 0,
    // かかとが着いたら、その強さ
    footfall: null as number | null,
    // 次に着く作品（近づくまでは -1）
    approaching: initialStop,
    // 着いたら、その作品の番号
    arrived: null as number | null,
  };

  // 弧長 s から見て、向き direction にある次の作品の位置（一周を超える分も含めた弧長）と、その作品の番号
  const nextStop = (s: number, direction: number) => {
    let best = { s: direction > 0 ? Infinity : -Infinity, index: 0 };
    const turns = Math.floor((s - stopS[0]) / length);
    for (let t = turns - 1; t <= turns + 2; t++)
      stopS.forEach((base, index) => {
        const at = base + t * length;
        if (
          direction > 0
            ? at > s + 0.5 && at < best.s
            : at < s - 0.5 && at > best.s
        )
          best = { s: at, index };
      });
    return best;
  };
  const stopIndexAt = (s: number) => {
    const q = mod(s - stopS[0], length) + stopS[0];
    return stopS.findIndex(
      (x) => Math.abs(x - q) < 1 || Math.abs(x + length - q) < 1,
    );
  };
  // 次の作品までの間に、敷居があるか
  const sillAhead = (s: number, direction: number) =>
    path.toSill(s, direction) < Math.abs(nextStop(s, direction).s - s);

  const point = new Vector3();
  const tangent = new Vector3();
  const look = new Vector3();
  const ahead = new Vector3();
  const room = new Vector3();
  const dir = new Vector3();
  const body = new Vector3();

  // 弧長 s を含む区間（後ろの作品の番号）
  const legAt = (s: number) => {
    const local = mod(s - stopS[0], length) + stopS[0];
    let leg = n - 1;
    for (let i = 0; i < n; i++) if (stopS[i] <= local) leg = i;
    return leg;
  };
  // 今いる所から行く先までの、歩く線と頭の向きを決める
  const planWalk = () => {
    const direction = Math.sign(w.target - w.s) || 1;
    const route = planRoute(path, w.point, w.s, w.target, w.lateral);
    const count = Math.max(2, Math.ceil(route.length / PLAN_STEP_CM));
    const step = route.length / count;
    const wants: number[] = [];
    const goalAt = path.turnedAt(w.target)
      ? turnPoint(room.set(...stops[stopIndexAt(w.target)].frame.center))
      : room.set(...stops[stopIndexAt(w.target)].frame.center);
    const lastSill = route.sills[route.sills.length - 1]?.d ?? -1;
    const sillAt = new Vector3();
    if (lastSill >= 0) route.at(lastSill, sillAt);
    // 作品が見えるか: 敷居を越えたか、敷居の開口越しに見えるか
    const inSight = (d: number) => {
      if (d > lastSill) return true;
      const t = (sillAt.z - body.z) / (goalAt.z - body.z);
      const crossing = body.x + (goalAt.x - body.x) * t;
      return t > 0 && t < 1 && Math.abs(crossing) < SEEN_THROUGH_CM;
    };
    // 見つけた所と、そのときの角度
    let found: { d: number; angle: number } | null = null;
    const { holdAngle, gazeAngle } = stops[stopIndexAt(w.target)];
    // 作品の向きと、見つけてから画面の内側に収める割合（縦長の画面だけ）
    const goalYaws: number[] = [];
    const kept: number[] = [];
    const narrow = 1 - smoothstep(...NARROW_VIEW, gazeAngle);
    for (let i = 0; i <= count; i++) {
      const d = step * i;
      route.at(Math.min(route.length, d + AHEAD_CM), ahead);
      const s = route.at(d, body, tangent);
      const left = route.length - d;
      lookAt(
        {
          s: i === count ? w.target : s,
          target: w.target,
          direction,
          lead: w.lead,
          body,
          left,
          ahead,
          crossing: route.sills.length > 0,
        },
        look,
      );
      dir.copy(look).sub(body).setY(0).normalize();
      // 歩いている間は、進む向きも少し混ぜる
      const mix = HEADING_MIX * smoothstep(0, 200, left);
      dir.x += (tangent.x - dir.x) * mix;
      dir.z += (tangent.z - dir.z) * mix;
      const want = Math.atan2(dir.x, dir.z);
      const toGoal = Math.atan2(goalAt.x - body.x, goalAt.z - body.z);
      const off = wrapAngle(want - toGoal);
      if (
        !found &&
        inSight(d) &&
        Math.abs(off) < FOUND_GOAL + FOUND_WIDER * narrow
      )
        found = { d, angle: Math.abs(off) };
      goalYaws.push(toGoal);
      kept.push(found ? narrow * smoothstep(0, HOLD_IN_CM, d - found.d) : 0);
      if (!found) {
        wants.push(want);
        continue;
      }
      const most =
        holdAngle +
        Math.max(0, found.angle - holdAngle) *
          (1 - smoothstep(0, HOLD_IN_CM, d - found.d));
      wants.push(toGoal + Math.max(-most, Math.min(most, off)));
    }
    // 行きつ戻りつを除いてならすと、見つけた作品から最大で 13 度ほど外れる。縦長の画面ではそれで端が切れるので、
    // 画面の内側へなめらかに寄せる
    const yaw = planHeading(head.yaw, wants).map((planned, i) => {
      const off = wrapAngle(planned - goalYaws[i]);
      const inside = gazeAngle * Math.tanh(off / gazeAngle);
      return planned + (inside - off) * kept[i];
    });
    w.plan = { step, yaw };
    w.planFrom = head.yaw;
    w.pitchFrom = w.pitch;
    w.eyeFrom = { ...w.eyeRef };
    // 今の速度のうち、線に沿う分はそのまま歩く速さに（行く先までに止まれる速さまで）、残りは少し流れて消える
    route.at(0, body, tangent);
    const { x, z } = w.velocity;
    w.v = Math.min(
      x * tangent.x + z * tangent.z,
      Math.sqrt(2 * DECEL * route.length),
    );
    w.a = 0;
    w.carryV = { x: x - tangent.x * w.v, z: z - tangent.z * w.v };
    w.route = route;
    w.d = 0;
    w.routeAt = w.time;
  };
  const plannedYaw = (d: number) => {
    const { yaw, step } = w.plan;
    const x = Math.min(yaw.length - 1, Math.max(0, d / step));
    const i = Math.min(yaw.length - 2, Math.floor(x));
    return yaw[i] + (yaw[i + 1] - yaw[i]) * (x - i);
  };

  // 隣の部屋を回す（lib/nextRoom.ts）。次にまたぐ敷居に合わせた向きへ、どの敷居も見えていないときに変える
  const turnRoom = (pointAt: Vector3, yaw: number) => {
    const next = w.route?.sills.find((sill) => sill.d > w.d);
    const direction = Math.sign(w.target - w.s) || w.heading;
    // 隣の部屋の 2 枚の間を歩くときは、そのまま続けて進んでくぐる敷居に合わせておく
    // （歩き出してから行き先が延びると、敷居が見えないうちに回す機会が無い）。着く手前で元に戻す
    const beside =
      w.route?.sills.length === 0 &&
      w.route.length - w.d > SETTLE_ROOM_CM &&
      pointAt.z > NEAR_SILL_Z + BESIDE_FROM_SILL_CM &&
      pointAt.z < FAR_SILL_Z - BESIDE_FROM_SILL_CM;
    const s = next
      ? next.s - direction
      : beside
        ? w.s + direction * (path.toSill(w.s, direction) - 1)
        : w.s;
    const turned = path.turnedAt(s);
    const roomTurned = path.roomTurnedAt(s);
    if (turned === w.turned && roomTurned === w.roomTurned) return;
    const x = w.turned ? turnPoint(room.copy(pointAt)).x : pointAt.x;
    const z = w.turned ? room.z : pointAt.z;
    const facing = yaw + (w.turned ? PI : 0);
    const seen = (z > NEAR_SILL_Z ? [NEAR_SILL_Z, FAR_SILL_Z] : [NEAR_SILL_Z])
      .flatMap((sill) =>
        [-1, 0, 1].map((side) =>
          Math.atan2((side * DOORWAY.width) / 2 - x, sill - z),
        ),
      )
      .some((to) => Math.abs(wrapAngle(to - facing)) < SILL_UNSEEN);
    const late = next
      ? next.d - w.d < TURN_ROOM_BY_CM
      : w.d === w.route?.length;
    if (seen && !late) return;
    w.turned = turned;
    w.roomTurned = roomTurned;
  };

  const setOff = (target: number, pose: BodyPose) => {
    const jitter = () => rand() * 2 - 1;
    const sign = Math.sign(target - w.s);
    const from = stopIndexAt(w.s);
    w.speed = WALK_SPEED * (1 + jitter() * SPEED_JITTER);
    w.lead = LOOK_LEAD_CM * (1 + jitter() * LEAD_JITTER);
    w.lateral[sign > 0 ? from : (from - 1 + n) % n] = jitter() * LATERAL_CM;
    // 今の体の位置と頭の向きから始める
    const { turned } = w;
    w.point.copy(pose.position).setY(0);
    if (turned) turnPoint(w.point);
    head.yaw = wrapAngle(pose.yaw + (turned ? PI : 0));
    head.rate = pose.yawRate;
    head.accel = 0;
    w.pitch = pose.pitch;
    w.pitchRate = pose.pitchRate;
    w.eyeRef = { x: Math.sin(head.yaw), z: Math.cos(head.yaw) };
    const flip = turned ? -1 : 1;
    w.velocity = { x: pose.velocity.x * flip, z: pose.velocity.z * flip };
    w.carryY = pose.position.y - eyeY;
    w.carryRoll = pose.roll;
    // 立った姿勢から 1 歩目を踏み出す（踏み出す足は、前に止まったときの続き）
    w.phase = Math.ceil(w.phase) + FIRST_STEP_PHASE;
    w.setOffAt = w.time;
    w.from = w.s;
    w.focus =
      1 /
      Math.max(
        30,
        wallDistance(pose.position.x, pose.position.z, pose.yaw, false),
      );
    w.beyond = w.focus;
    w.near = w.focus;
    w.far = w.focus;
    w.door = 0;
    w.onGoal = 0;
    w.pictures = 1;
    w.clear = CLEAR_ANGLE;
    out.backdrop.weight = 0;
  };

  const depart = (target: number, pose: BodyPose) => {
    const turningBack = w.walking && Math.sign(target - w.s) !== w.heading;
    if (!w.walking) setOff(target, pose);
    // 敷居へ向かうときと引き返すときは、向きが合うまで小さな歩で体を回す
    if (!w.walking || turningBack) {
      w.aligning = turningBack || sillAhead(w.s, target > w.s ? 1 : -1);
      w.misaligned = PI;
    }
    w.target = target;
    w.brake = null;
    w.walking = true;
    planWalk();
  };

  // 次へ（1）・戻る（-1）。止まっているなら隣の作品へ。同じ向きに歩いているなら、さらに先の作品へ。
  // 逆向きなら、いま歩いている区間の、後ろの作品へ戻る
  const request = (direction: 1 | -1, pose: BodyPose) => {
    const moving = w.walking ? Math.sign(w.target - w.s) : 0;
    depart(nextStop(moving === direction ? w.target : w.s, direction).s, pose);
  };

  // 作品 k へ。一周のうち、近い側を通る
  const goTo = (k: number, pose: BodyPose) => {
    const ahead = mod(stopS[k] - w.s, length);
    if (Math.min(ahead, length - ahead) < 1) return;
    depart(w.s + (ahead <= length / 2 ? ahead : ahead - length), pose);
  };

  const step = (dt: number) => {
    out.arrived = null;
    out.footfall = null;
    if (!w.walking) return out;
    w.time += dt;

    const { route } = w;
    if (!route) return out;
    const direction = Math.sign(w.target - w.s);
    const since = w.time - w.setOffAt;

    // 歩く: 残りの距離が、なめらかに止まるのに要る距離になったら止まり始める
    const remaining = route.length - w.d;
    if (!w.brake && w.v > 0 && remaining <= (w.v * w.v) / (2 * DECEL))
      w.brake = {
        v: w.v,
        distance: remaining,
        // 速さを smoothstep の形で 0 にすると、進む距離は「始めの速さ × 時間 ÷ 2」
        s: (2 * remaining) / w.v,
        t: 0,
      };
    if (w.brake) {
      const b = w.brake;
      b.t += dt;
      const u = Math.min(1, b.t / b.s);
      w.v = b.v * (1 - smoothstep(0, 1, u));
      w.d =
        u >= 1
          ? route.length
          : route.length - b.distance * (1 - 2 * (u - u ** 3 + u ** 4 / 2));
    } else {
      const alignedPace = w.aligning
        ? 1 - (1 - TURN_STEP_PACE) * smoothstep(...TURN_ALIGNED, w.misaligned)
        : 1 -
          SIDEWAYS_SLOW *
            smoothstep(...SIDEWAYS, w.misaligned) *
            smoothstep(...SIDEWAYS_FROM_S, since);
      // 小さく回り込む所では速さを落とす（人の歩く速さは、曲がりの半径の 1/3 乗に従う）
      let bend = 1;
      if (remaining > BEND_FROM_TARGET_CM) {
        route.at(w.d + BEND_AHEAD_CM / 2, body, point);
        route.at(w.d + BEND_AHEAD_CM * 1.5, body, tangent);
        const radius = BEND_AHEAD_CM / Math.max(point.angleTo(tangent), 1e-3);
        bend = Math.min(1, Math.cbrt(radius / BEND_RADIUS_CM));
      }
      const desired = Math.min(
        w.speed *
          smoothstep(...(w.aligning ? TURN_SET_OFF_S : SET_OFF_S), since) *
          alignedPace *
          bend,
        route.paceAt(w.d + w.v * PACE_AHEAD_S),
      );
      const command = Math.min(ACCEL, Math.max(-ACCEL, (desired - w.v) * 4));
      w.a += (command - w.a) * (1 - Math.exp(-ACCEL_SMOOTH * dt));
      w.v += w.a * dt;
      w.d += w.v * dt;
      // 近すぎて止まりきれないときも、行き過ぎない
      if (w.d >= route.length) {
        w.d = route.length;
        w.v = 0;
      }
    }
    const left = Math.max(0, route.length - w.d);
    const s = route.at(w.d, point, tangent);
    w.s = left === 0 ? w.target : s;

    // 線に沿わない勢い: 始めの速度のまま少し流れ、戻ってくる
    const carryS =
      CARRY_S + Math.hypot(w.carryV.x, w.carryV.z) * CARRY_S_PER_SPEED;
    const u = Math.min(1, (w.time - w.routeAt) / carryS);
    const drift = carryS * u * (1 - u) ** 3;
    point.x += w.carryV.x * drift;
    point.z += w.carryV.z * drift;
    if (dt > 0)
      w.velocity = {
        x: (point.x - w.point.x) / dt,
        z: (point.z - w.point.z) / dt,
      };
    w.point.copy(point);
    turnRoom(w.point, head.yaw);
    const { turned } = w;
    const turnYaw = turned ? PI : 0;
    const keep = 1 - smoothstep(0, 1.6, since);

    // 体の動き: 立ち足の上を重心が越えていく（lib/tour/gait.ts）。足音も同じ歩から鳴らす
    const speed = Math.abs(w.v);
    const phaseBefore = w.phase;
    // その場で回っている間も足は踏み替える。歩いているなら、歩の中で回る
    const pivot = turnSteps(head.rate);
    w.phase = Math.max(advanceGait(w.phase, speed, dt), w.phase + pivot * dt);
    const gait = gaitPose(
      w.phase,
      Math.max(
        speed,
        TURN_SWAY_SPEED * smoothstep(0, 1, pivot / TURN_SWAY_STEPS),
      ),
    );
    if (heelLanded(phaseBefore, w.phase))
      out.footfall = footfallForce(speed, head.rate);
    const fx = tangent.x;
    const fz = tangent.z;
    body.set(
      point.x + fx * gait.forward - fz * gait.right,
      eyeY + gait.up + w.carryY * keep,
      point.z + fz * gait.forward + fx * gait.right,
    );
    // 頭を回した分だけ、目の位置が首の軸のまわりを動く。立ち止まるまでに、その作品の正面の位置に合わせる
    const goalIndex = stopIndexAt(w.target);
    const goal = stops[goalIndex];
    const facing = goal.frame.yaw + (path.turnedAt(w.target) ? 0 : PI);
    const settle =
      1 - smoothstep(0, Math.min(EYE_REF_WITHIN_CM, route.length), left);
    w.eyeRef = {
      x: w.eyeFrom.x + (Math.sin(facing) - w.eyeFrom.x) * settle,
      z: w.eyeFrom.z + (Math.cos(facing) - w.eyeFrom.z) * settle,
    };
    const [eyeX, eyeZ] = eyeShift(w.eyeRef, head.yaw);
    body.x += eyeX;
    body.z += eyeZ;

    // 頭の向き: 決めておいた向きを追う。歩き出しは、少しずつ向き始める
    if (direction !== 0) w.heading = direction;
    // 止まらずに作品の前を通り抜けて、敷居へ向かう区間に入った: 立ち止まった所からと同じように振り返る
    const leg = legAt(w.s);
    if (leg !== w.leg && direction !== 0 && sillAhead(w.s, direction))
      w.aligning = true;
    w.leg = leg;
    // 縦長の画面: 頭は決めた向きを遅れて追うので、その分だけ先の向きを追う（絵の脇を歩く間、端で切れない）
    const early =
      w.v *
      HEAD_LAG_S *
      (1 - smoothstep(...NARROW_VIEW, goal.gazeAngle)) *
      smoothstep(1.8, 3.2, since);
    const wantYaw =
      w.planFrom +
      (plannedYaw(w.d + early) - w.planFrom) *
        smoothstep(0, TURN_LOOK_S, w.time - w.routeAt);
    advanceHead(head, wantYaw, w.phase, dt);
    w.misaligned = Math.abs(
      wrapAngle(head.yaw - Math.atan2(tangent.x, tangent.z)),
    );
    if (w.misaligned < TURN_ALIGNED[0]) w.aligning = false;

    // 上下: 歩き出したときの角度から、着く作品を見る角度へ
    const rise = Math.atan2(goal.frame.center[1] - eyeY, goal.viewingDistance);
    const wantPitch =
      w.pitchFrom + (rise - w.pitchFrom) * smoothstep(0, route.length, w.d);
    const tilt = springStep(w.pitch, w.pitchRate, wantPitch, PITCH_OMEGA, dt);
    w.pitch = tilt.x;
    w.pitchRate = tilt.v;

    out.position.copy(body);
    if (turned) turnPoint(out.position);
    out.yaw = wrapAngle(head.yaw + turnYaw);
    out.pitch = w.pitch;
    out.roll = gait.roll * rad + bank(speed, head.rate) + w.carryRoll * keep;

    // ピント: 目は頭より少し先に行く先へ向く。その視線が当たる所に合わせる
    const { x, z } = out.position;
    // 行く先の作品が見えたら、頭より先に、目をそこへ移す
    const [goalX, , goalZ] = goal.frame.center;
    const seenGoal = sightFrom(
      { x: goalX, z: goalZ, yaw: goal.frame.yaw },
      x,
      z,
      out.yaw,
      w.roomTurned,
    );
    const spotted = seenGoal ? 1 - smoothstep(...SPOT_GOAL, seenGoal.angle) : 0;
    // 行く先が変わったら、探し直す（前の割合のまま新しい行く先へ向けると、目が一瞬、逆へ振れる）
    if (w.goalSpotted !== goalIndex) {
      w.goalSpotted = goalIndex;
      w.onGoal = 0;
    }
    w.onGoal += (spotted - w.onGoal) * (1 - Math.exp(-ON_GOAL_RATE * dt));
    const turnedGoal = goalZ > NEAR_SILL_Z && w.roomTurned ? -1 : 1;
    const toGoal = Math.atan2(
      turnedGoal * goalX - x,
      (turnedGoal < 0 ? NEAR_SILL_Z + FAR_SILL_Z - goalZ : goalZ) - z,
    );
    const wantGaze = wantYaw + turnYaw;
    const gaze = eyeYaw(
      out.yaw,
      wantGaze + wrapAngle(toGoal - wantGaze) * w.onGoal,
      goal.gazeAngle,
    );
    const sill = route.sills.find(({ d }) => d > w.d);
    const peer =
      Math.abs(z - NEAR_SILL_Z) < 150
        ? 1
        : sill
          ? 1 -
            (1 - PEER_AT) *
              smoothstep(PEER_IN_CM[1], PEER_IN_CM[0], sill.d - w.d)
          : 0;
    const wall = 1 / Math.max(30, wallDistance(x, z, gaze, false));
    const door = doorAhead(x, z, gaze);
    // 視線が出入り口の縁を越えると、当たる所までの距離が跳ぶ。向こうの部屋は、少しずつ鮮明になる
    const slow = 1 - Math.exp(-BEYOND_RATE * dt);
    w.beyond = approach(
      w.beyond,
      door.weight > 0 ? 1 / Math.max(30, door.distance) : wall,
      slow,
    );
    w.door += (door.weight - w.door) * slow;
    const { beyond } = w;
    // 出入り口の向こうへ目を移している割合。通り過ぎるだけの出入り口は、画面に絵が無いときだけ見る
    const { nearest } = noticed(
      sights,
      x,
      z,
      gaze,
      out.yaw,
      w.roomTurned,
      wall,
    );
    const { gazeAngle } = goal;
    const alone = smoothstep(gazeAngle, 1.5 * gazeAngle, nearest);
    const share = w.door * (peer > 0 ? peer : alone);
    // 壁から向こうの部屋へ目を移す間は、どちらも鮮明にしておく（間の何も無い所にだけ合い、画面のどこも
    // 鮮明でない瞬間を作らない）
    const both = Math.min(1, 6 * share * (1 - share));
    const toDoor = wall + (beyond - wall) * share;
    const sides = [wall, beyond].map((d) => toDoor + (d - toDoor) * both);
    // 当たっている所と、近くにある絵のどれもが鮮明になる所に合わせる
    const found = noticed(sights, x, z, gaze, out.yaw, w.roomTurned, toDoor);
    const k = 1 - Math.exp(-PICTURE_RATE * dt);
    w.near += (Math.max(found.near, ...sides) - w.near) * k;
    w.far += (Math.min(found.far, ...sides) - w.far) * k;
    // 敷居へ向かう歩き: 視線が出入り口に近づくまでは、近くの絵を見る
    w.pictures += ((peer > 0 ? 1 - door.weight : 1) - w.pictures) * slow;
    w.clear +=
      (CLEAR_ANGLE + (found.clear - CLEAR_ANGLE) * w.pictures - w.clear) *
      (1 - Math.exp(-CLEAR_RATE * dt));
    const middle = 2 / (1 / w.near + 1 / w.far);
    w.focus = approach(
      w.focus,
      toDoor + (middle - toDoor) * w.pictures,
      1 - Math.exp(-FOCUS_RATE * dt),
    );
    out.sharp[0] = 1 / (sides[0] + (w.near - sides[0]) * w.pictures);
    out.sharp[1] = 1 / (sides[1] + (w.far - sides[1]) * w.pictures);
    const backdrop = backdropAhead(x, z, gaze);
    out.backdrop.distance = backdrop.distance;
    out.backdrop.weight += (backdrop.weight - out.backdrop.weight) * slow;
    // 壁と向こうの部屋の両方を鮮明にしている間は、奥行きのぼけが弱まる。その分、視線から離れた所のぼけを強める
    const deep =
      Math.min(1, 4 * peer) *
      (1 - w.pictures) *
      smoothstep(0.1, 0.6, Math.abs(Math.log(out.sharp[1] / out.sharp[0])));
    const distance = 1 / w.focus;
    out.focus.set(
      x + Math.sin(gaze) * distance,
      eyeY,
      z + Math.cos(gaze) * distance,
    );
    out.clearCm = distance * Math.tan(w.clear);
    out.around =
      smoothstep(0, 1.2, since) * smoothstep(0, 260, left) * (1 + 0.9 * deep);

    // 次に着く作品と、目が動き出すか
    const coming = nextStop(w.s - direction * 0.6, direction || 1);
    out.approaching =
      Math.abs(coming.s - w.s) < AWAKE_WITHIN_CM ? coming.index : -1;

    // 着いた: 止まって、頭の向きが落ち着いたら、立つ人の視点に渡す
    if (
      left === 0 &&
      u >= 1 &&
      Math.abs(wantYaw - head.yaw) < 0.0008 &&
      Math.abs(wantPitch - w.pitch) < 0.002 &&
      Math.abs(head.rate) + Math.abs(w.pitchRate) < 0.01
    ) {
      w.walking = false;
      w.aligning = false;
      out.arrived = goalIndex;
      out.approaching = goalIndex;
      out.around = 0;
      out.focus.set(...goal.frame.center);
    }
    return out;
  };

  return {
    path,
    state: w,
    head,
    step,
    request,
    goTo,
    // 隣の部屋を回しておくか（lib/nextRoom.ts）
    roomTurned: () => w.roomTurned,
    turned: () => w.turned,
    goalIndex: () => stopIndexAt(w.target),
  };
}
