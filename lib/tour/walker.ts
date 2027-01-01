import { Vector3 } from "three/webgpu";
import {
  BACK_WALL_Z,
  DOORWAY,
  FLOOR_Y,
  ROOM,
  VIEWER_EYE_HEIGHT_CM,
  WALL_THICKNESS_CM,
} from "@/lib/galleryRoom";
import { FAR_SILL_Z, NEAR_SILL_Z, NEXT_ROOM } from "@/lib/nextRoom";
import { createFocus } from "./focus";
import { advanceGait, footfallForce, gaitPose, heelLanded } from "./gait";
import { goalFrom, type Sight } from "./gaze";
import {
  advanceHead,
  bank,
  eyeShift,
  GAIN,
  type HeadTurn,
  turnSteps,
} from "./head";
import { mod, smoothstep, springStep, wrapAngle } from "./motion";
import { buildTourPath, turnPoint } from "./path";
import { indexAt, planRoute, type Route, WALK_SPEED } from "./route";
import { STANDING_FOV_DEG, screenView, type TourStop } from "./stops";
import { planSweep, type Sweep, type Walls } from "./sweep";

// 作品から作品へ歩く視点の計算（描画に依存しない。tools/tour/ で、画面を使わずに調べられる）。
// 計算は途中で回らない一続きの座標で行い、最後に部屋の座標に直す（lib/tour/path.ts）
// - 歩き出すときに、行く先までの線を 1 本引く（lib/tour/route.ts）。体はその線に沿って、進みながら向きを変える
// - 頭は、線の少し先を見る。着く手前では、先が作品になる。頭だけの動きは無い
// - 上下の向きは、着くまでに 1 回、次の絵を見る角度へゆっくり移すだけ
// - ピントは、いま視線が当たっている所に合わせる（lib/tour/focus.ts）
// - 移動中にもう一度「次へ」で止まらずその先へ。逆向きなら、回り込んで戻る

const { PI } = Math;
const rad = PI / 180;

// 加速・減速の強さ（cm/s²）
const ACCEL = 45;
// 止まるとき: 最後の 2〜3 歩で体重を受け止め、速さがなめらかに 0 になる（平均の減速、cm/s²）
const DECEL = 25;
// 曲がりきれる速さのこの倍より速ければ、強く減速する（cm/s²）
const SHARP_FROM = 1.3;
const SHARP_DECEL = 130;
// 加速の変わり方をならす（1 秒あたり。急に踏み出さない）
const ACCEL_SMOOTH = 5;
// 毎回の違い: 速さ ±8%（道筋の違いは lib/tour/route.ts）
const SPEED_JITTER = 0.08;
// 頭が見る、線の先までの距離（cm）。線が終わる先は、作品の中心へ続く
const LOOK_AHEAD_CM = 200;
// 隣の部屋から出るときは、戸口の先まで見る（足す距離、cm）。斜めにくぐるので、線の先だけを見ていると、
// くぐった先の部屋の角へ向いてから、行く先へ振り戻す。敷居をまたいでから元に戻す区間（cm）
const LOOK_OUT_CM = 250;
const LOOK_OUT_UNTIL_CM: [number, number] = [-50, 500];
// 行く先の作品が、頭の向きからこの角度（ラジアン）の内に見えたら（目の端に入れば気づく）、画面の外へ逃がさない。
// 見つけた作品から目を離して線の先を見ると、部屋の内側へ振れてから戻る動きになる
const SPOTTED = 60 * rad;
// 歩く間、行く先の作品が画面の真ん中から離れていてよい幅は、横の画角の半分からこの角度（ラジアン。横長の画面と縦長の
// 画面）を引いた分。横長では、作品を画面の中に置いたまま進む先を見る（真ん中に捉え続けると、部屋の角や戸口が画面から
// 出て、壁と絵だけが大きくなり、ズームに見える）。縦長の画面では 0 になり、いつも真ん中に捉える（狭い画面で離すと、
// 見ている物が端で切れ、首を振ったように見える）。額縁の端が、画面のこの割合より外へ出る分も狭める
const OFF_CENTER_FROM: [number, number] = [10 * rad, 20 * rad];
const OFF_CENTER_MOST = 20 * rad;
const FRAME_WITHIN = 0.85;
// 真ん中から少し離れていてもよいのは、着くまでの残りがこの距離（cm）まで。近づくにつれて正面に捉える
const CENTER_GOAL_CM: [number, number] = [40, 260];
// 縦長の画面で画角を広げる時間（歩き出してからの秒。見ていた絵から向きを変える間に広げ、絵が縮んで見えないように
// する）、変わる速さ（1 秒あたり）、戻し始める、着くまでの残りの距離（cm）
const WIDEN_S: [number, number] = [0.35, 1.5];
const WIDEN_RATE = 5;
const WIDEN_BACK_CM = 700;
// 見つけてから、頭が向くまでの早さ（1 秒あたり）
const TURN_TO_GOAL_RATE = 4;
// 作品を通り越して線の先を見るときに、OFF_CENTER_FROM の幅を狭める割合
const PAST_GOAL = 0.6;
// 敷居をこれだけ（cm）過ぎたら、脇の壁の、戸口からこれだけ離れた所から見始める。視線を移す時間（秒）と、
// どちら側へ歩いていくかを測る、敷居からの距離（cm）
const ENTERED_CM = 20;
const BESIDE_DOOR_CM = 160;
const ENTER_LOOK_S = 1.6;
const SIDE_AFTER_CM = 200;
// 敷居から展示室へ入って歩くとき、行く先の作品を捉え始める、着くまでの残りの距離（cm。横長の画面と縦長の画面）。
// 縦長の狭い画面では、捉えないまま進むと、一度見えた作品が画面の外へ出てしまう
const CATCH_CM: [number, number] = [290, 700];
// 敷居から隣の部屋へ入ったら、行く先の隣に掛かった奥の絵を見て歩き、着くまでの残りがこの距離（cm）の間に、行く先へ
// 目を移す。入ってすぐ行く先を見ると、あとはまっすぐ寄るだけになる。見始めるのは、敷居のこれだけ（cm）手前
const TO_GOAL_CM: [number, number] = [90, 270];
const BEFORE_SILL_CM = 200;
// 作品の向きの変わる速さをならす速さ（1 秒あたり）
const GOAL_RATE_FOLLOW = 6;
// 壁の絵を見ながら歩くときに、その動きを先回りして追い始める時間（歩き出してからの秒）。始めから先回りすると、
// 歩き出しに大きく向きを変える勢いが足されて、途中の絵を一度行き過ぎる
const FOLLOW_SWEEP_S: [number, number] = [0.6, 3];
// 体ごと作品へ向き直る間の、着くまでの残りの距離（cm）
const FACE_GOAL_CM: [number, number] = [30, 180];
// 壁の絵を見ながら歩くときに、進む向きから横を向ける角度の上限（ラジアン。首と肩を回す）
const SWEEP_TURN = 88 * rad;
// 歩き出しに、体重を前へ移して速さを上げ始める時刻と、普通に踏み出せる時刻（秒）
const SET_OFF_S: [number, number] = [0.05, 1];
// 歩き出しに、見ていた絵から線の先へ目を移し終えるまでの時間（秒）
const LOOK_AWAY_S = 1.9;
// 隣の部屋から出るときは、戸口がほぼ真後ろにある。大きく向きを変えるときほど人は速く回るので、目を移す時間（秒）を
// 短くし、頭が回る速さの上限（ラジアン/秒）を上げる。ほかと同じ速さだと、脇の絵の真横まで来てから戸口へ向き直る
const LOOK_AWAY_OUT_S = 1.5;
const TURN_OUT_RATE = 66 * rad;
// 毎回の違い（±。いつも同じ間で向き直らない）と、歩いている途中で行く先を変えたときの時間（秒）
const LOOK_AWAY_JITTER = 0.25;
const LOOK_AWAY_MOVING_S = 1.1;
// 歩き出しの歩の進み: 両足で立った所から踏み出し、最初のかかとが着くまで
const FIRST_STEP_PHASE = 0.4;
// 上下の向きを変え始めるときに、始めの動きを受け継ぐ速さ（1 秒あたり）
const PITCH_OMEGA = 4;
// その場で踏み替えるときの体の揺れを、歩く速さに直した値（cm/s。1 秒に 1.5 歩踏み替えるとき）
const TURN_SWAY_SPEED = 48;
const TURN_SWAY_STEPS = 1.5;
// 目の位置の基準を、立ち止まる向きへ移す区間の長さ（着くまでの残り、cm）。
// 時間で追うと、始めた所で速度が段になり、体が一瞬横へ滑って見えた（2026-12-30）
const EYE_REF_WITHIN_CM = 450;
// 曲がりきれる速さ（lib/tour/route.ts）を、これだけ先の所で見る（秒。速さは少し遅れて変わる）
const PACE_AHEAD_S = 0.35;
// これより速ければ、行く先を変えたときに、歩いている向きから線を引き直す（cm/s）
const MOVING_SPEED = 30;
// 目が動き出す、次の作品までの残りの距離（cm）
const AWAKE_WITHIN_CM = 300;
// 歩く線に沿わない勢い（近寄る途中の流れ）を消す時間（秒）: 最短と、速さ（cm/s）あたり
const CARRY_S = 0.8;
// 線を引き直したときの、歩の揺れの差を消す時間（秒）
const SWAY_CARRY_S = 0.7;
const CARRY_S_PER_SPEED = 0.03;

// 隣の部屋を回してよいのは、敷居が画面に入っていないとき（視線からこの角度の外。ラジアン）。
// 敷居の手前のこの距離（cm）までに回せなければ、そこで回す
const SILL_UNSEEN = 58 * rad;
const TURN_ROOM_BY_CM = 110;
// くぐる敷居がこれより遠ければ、見えていても回せる（cm）
const SILL_COPY_CM = 480;
// 敷居をまたいでいる間（cm）は回さない
const IN_SILL_CM = 60;
const SETTLED_S = 0.8;
// 隣の部屋の作品の前では、部屋をいつもの向きにしておく。戻し始める、着くまでの残りの距離（cm）
const SETTLE_ROOM_CM = 60;
// 2 枚の間を歩いているとみなす、敷居からの距離（cm。敷居の上で引き返したときは、部屋を回さない）
const BESIDE_FROM_SILL_CM = 200;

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
  // 画面の横 ÷ 縦（後から setAspect で変えられる）
  aspect: number,
  rand: () => number = Math.random,
) {
  const eyeY = FLOOR_Y + VIEWER_EYE_HEIGHT_CM;
  const path = buildTourPath(stops);
  const focus = createFocus(sights);
  let view = screenView(aspect);
  let viewAspect = aspect;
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
    pitch: 0,
    pitchRate: 0,
    // 目の位置の弧（lib/tour/head.ts）の基準にする頭の向き（床の上のベクトル）
    eyeRef: { x: 0, z: 0 },
    // 線を引いたときの、その値
    eyeFrom: { x: 0, z: 0 },
    // 体の位置（揺れと、頭を回した分を含まない。一続きの座標）と、その速度
    point: new Vector3(),
    velocity: { x: 0, z: 0 },
    // 立ち止まった所から歩き出した時刻
    setOffAt: Number.NEGATIVE_INFINITY,
    // 同じ部屋の中を歩くときに、壁の上を進む視線（lib/tour/sweep.ts。部屋を移るときは null）と、
    // 視線が行く先の絵に届いた割合（0〜1）
    sweep: null as Sweep | null,
    sweepAt: 0,
    reached: 1,
    // 隣の部屋から出る敷居の、線の上の位置（cm。出ないなら null）
    leaving: null as number | null,
    // 歩き出したときに持っていた、高さのずれ・傾き（消していく）
    carryY: 0,
    carryRoll: 0,
    // 線を引いた時刻に持っていた、線に沿わない速度（消していく）
    carryV: { x: 0, z: 0 },
    routeAt: 0,
    // 立っていた所から歩き出したときの、頭の向き
    stoodYaw: 0,
    // 歩の揺れ（体の位置からの、目の位置のずれ）と、線を引き直したときに跳んだ分（消していく）
    sway: new Vector3(),
    carrySway: null as Vector3 | null,
    swayFrom: new Vector3(),
    // 一続きの座標が部屋の座標から回っているか、隣の部屋を回しているか
    turned: path.turnedAt(stopS[initialStop]),
    roomTurned: path.roomTurnedAt(stopS[initialStop]),
    // 見つけた行く先の作品のほうを見ている割合（0〜1）
    onGoal: 0,
    // 歩く間に広げている、縦の画角（度）
    widen: 0,
    // 見つけたとき、その作品が頭の向きのどちら側にあったか（正が左、まだなら 0）
    foundSide: 0,
    // 行く先の作品の向きの、前のフレームの値と、変わる速さ（ラジアン/秒。ならした値）
    goalYaw: null as number | null,
    goalRate: 0,
    // 線を引いたときの、頭の左右と上下の向き
    yawFrom: 0,
    lookAwayS: LOOK_AWAY_S,
    pitchFrom: 0,
    // 最後に歩いた向き（s が増える向きが 1）
    heading: 1,
    // 止まり始めてから: 始めの速さ、残りの距離（弧長）、かける時間、経った時間（秒）。歩いている間は null
    brake: null as { v: number; distance: number; s: number; t: number } | null,
    time: 0,
    // 歩数（lib/tour/gait.ts）
    phase: 0,
  };
  const head: HeadTurn = { yaw: 0, rate: 0, accel: 0 };

  // 1 フレーム分の結果（部屋の座標）
  const out = {
    position: new Vector3(),
    yaw: 0,
    pitch: 0,
    roll: 0,
    // 縦の画角に足す分（度）
    widen: 0,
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
  // 弧長 s の作品が、隣の部屋にあるか
  const inNext = (s: number) => stops[indexAt(path, s)].perimeter === null;
  // 弧長 s の作品を正面から見る向き（一続きの座標）
  const facingAt = (s: number) =>
    stops[indexAt(path, s)].frame.yaw + (path.turnedAt(s) ? 0 : PI);

  const point = new Vector3();
  const look = new Vector3();
  const room = new Vector3();
  const body = new Vector3();
  const sway = new Vector3();

  // 壁の上を進む視線を決める（今いる部屋の、一続きの座標で）
  // entering: 敷居から入ってきて、歩いていく側（x の向き）。入った脇の壁から見始める
  const sweepWalls = (entering?: number): Sweep | null => {
    const { z } = w.point;
    const half = WALL_THICKNESS_CM / 2;
    const inNext = z > NEAR_SILL_Z && z < FAR_SILL_Z;
    const mirror = NEAR_SILL_Z + FAR_SILL_Z;
    const walls: Walls = inNext
      ? {
          halfWidth: NEXT_ROOM.width / 2,
          z0: NEAR_SILL_Z + half,
          z1: FAR_SILL_Z - half,
        }
      : {
          halfWidth: ROOM.width / 2,
          z0: z < NEAR_SILL_Z ? BACK_WALL_Z : FAR_SILL_Z + half,
          z1: z < NEAR_SILL_Z ? NEAR_SILL_Z - half : mirror - BACK_WALL_Z,
        };
    room.set(...stops[indexAt(path, w.target)].frame.center);
    if (path.turnedAt(w.target)) turnPoint(room);
    // 隣の部屋の絵は、部屋と座標のどちらか一方だけが回っているときに、回った所にある
    const turned = inNext ? w.turned !== w.roomTurned : w.turned;
    // 戸口から部屋の中への向き
    const into = z < (NEAR_SILL_Z + FAR_SILL_Z) / 2 ? -1 : 1;
    return planSweep({
      walls,
      from: { x: w.point.x, z },
      yaw: entering
        ? Math.atan2(
            entering * walls.halfWidth - w.point.x,
            into * BESIDE_DOOR_CM,
          )
        : head.yaw,
      goal: { x: room.x, z: room.z },
      direction: entering
        ? entering * into
        : inNext
          ? null
          : Math.sign(w.target - w.s) || 1,
      pictures: sights
        .filter((sight) => sight.z > NEAR_SILL_Z === inNext)
        .map((sight) =>
          turned ? { x: -sight.x, z: mirror - sight.z } : sight,
        ),
      narrow: view.narrow,
      entered: entering !== undefined,
    });
  };

  // 隣の部屋で、行く先と同じ壁の、いちばん近い絵の向き（一続きの座標）
  const besideYaw = (goal: TourStop) => {
    const [gx, , gz] = goal.frame.center;
    let best: Sight | null = null;
    for (const sight of sights) {
      const apart = Math.abs(sight.z - gz);
      if (Math.abs(sight.x - gx) > 30 || apart < 30) continue;
      if (!best || apart < Math.abs(best.z - gz)) best = sight;
    }
    if (!best) return null;
    const turned = w.turned !== w.roomTurned;
    const x = turned ? -best.x : best.x;
    const z = turned ? NEAR_SILL_Z + FAR_SILL_Z - best.z : best.z;
    return Math.atan2(x - w.point.x, z - w.point.z);
  };

  // 今いる所から行く先までの、歩く線を引く。walking: 歩いている途中か
  // （絵へ寄っている途中から歩き出すときは、立っているのと同じ。寄る勢いは carryV で流れて消える）
  const plan = (walking: boolean) => {
    const { x, z } = w.velocity;
    const speed = Math.hypot(x, z);
    const moving = walking && speed > MOVING_SPEED;
    const before = w.route;
    const route = planRoute(
      path,
      stops,
      {
        point: { x: w.point.x, z: w.point.z },
        s: w.s,
        // 頭の向きから途切れずに続く角度で
        yaw: moving
          ? head.yaw + wrapAngle(Math.atan2(x, z) - head.yaw)
          : head.yaw,
        bend: moving && before ? before.bendAt(w.d) : null,
        moving,
        turned: head.yaw - w.stoodYaw,
      },
      w.target,
      facingAt(w.target),
      rand() * 2 - 1,
      view.narrow,
    );
    w.onGoal = 0;
    w.foundSide = 0;
    w.goalYaw = null;
    w.goalRate = 0;
    w.yawFrom = head.yaw;
    w.pitchFrom = w.pitch;
    w.eyeFrom = { ...w.eyeRef };
    // 今の速度のうち、線に沿う分はそのまま歩く速さに（行く先までに止まれる速さまで）、残りは少し流れて消える
    const yaw = route.yawAt(0);
    const dir = { x: Math.sin(yaw), z: Math.cos(yaw) };
    w.v = Math.max(
      0,
      Math.min(x * dir.x + z * dir.z, Math.sqrt(2 * DECEL * route.length)),
    );
    w.a = 0;
    w.carryV = { x: x - dir.x * w.v, z: z - dir.z * w.v };
    const [first] = route.sills;
    w.leaving = first && w.point.z > NEAR_SILL_Z ? first.d : null;
    w.lookAwayS = moving
      ? LOOK_AWAY_MOVING_S
      : (w.leaving === null ? LOOK_AWAY_S : LOOK_AWAY_OUT_S) *
        (1 + (rand() * 2 - 1) * LOOK_AWAY_JITTER);
    w.sweep = route.sills.length || route.short ? null : sweepWalls();
    w.sweepAt = w.time;
    // 敷居から展示室へ入るときも、途中の絵を見終えるまでは、行く先に届いていない
    w.reached = w.sweep || (!moving && route.sills.length) ? 0 : 1;
    w.route = route;
    w.d = 0;
    w.routeAt = w.time;
    w.carrySway = walking ? w.sway.clone() : null;
    if (!walking) w.swayFrom.set(0, 0, 0);
  };

  // 横長の画面と縦長の画面の値の間を、画面の形で取る
  const mix = ([wide, narrow]: [number, number]) =>
    wide + (narrow - wide) * view.narrow;

  // 今の、横の画角の半分（ラジアン）。縦長の画面では、歩く間だけ広げている
  const halfFovNow = () =>
    Math.atan(
      (Math.tan(((STANDING_FOV_DEG + w.widen) / 2) * rad) /
        Math.tan((STANDING_FOV_DEG / 2) * rad)) *
        Math.tan(view.halfFov),
    );

  // 首だけで横を向けるのは headTurn まで。残りは、足を止める間に体ごと向き直る。off: 進む向きからの角度
  const withinReach = (off: number, left: number, turn: number) => {
    const most = turn + (PI - turn) * (1 - smoothstep(...FACE_GOAL_CM, left));
    return off / (1 + (off / most) ** 16) ** 0.0625;
  };

  const blendYaw = (from: number, to: number, u: number) =>
    from + wrapAngle(to - from) * u;

  // 線の上の d の所から見る向き。同じ部屋の中では、壁の上を進む視線の点
  const sweepYaw = (sweep: Sweep, route: Route, d: number, from: Vector3) => {
    const ahead = route.sills.length
      ? 1
      : smoothstep(0, w.lookAwayS, w.time - w.routeAt);
    w.reached = sweep.at(from, ahead, route.length - d, look);
    const along = route.yawAt(d);
    const off = wrapAngle(Math.atan2(look.x - from.x, look.z - from.z) - along);
    return along + withinReach(off, route.length - d, SWEEP_TURN);
  };

  // 部屋を移るときは、線の LOOK_AHEAD_CM 先。線が終わった先は、作品の中心へ続く
  const lookYaw = (route: Route, d: number, from: Vector3) => {
    const stop = stops[indexAt(path, w.target)];
    const far =
      d +
      LOOK_AHEAD_CM +
      (w.leaving === null
        ? 0
        : LOOK_OUT_CM * (1 - smoothstep(...LOOK_OUT_UNTIL_CM, d - w.leaving)));
    const beyond = far - route.length;
    route.at(far, look);
    if (beyond > 0) {
      room.set(...stop.frame.center).setY(0);
      if (path.turnedAt(w.target)) turnPoint(room);
      look.lerp(room, Math.min(1, beyond / stop.viewingDistance));
    }
    const along = route.yawAt(d);
    // 着く作品が近づくにつれて、歩きながら作品のほうを見る
    room.set(...stop.frame.center).setY(0);
    if (path.turnedAt(w.target)) turnPoint(room);
    const ahead =
      along + wrapAngle(Math.atan2(look.x - from.x, look.z - from.z) - along);
    const off = wrapAngle(Math.atan2(room.x - from.x, room.z - from.z) - along);
    const toGoal = along + withinReach(off, route.length - d, view.headTurn);
    // 遠いうちは線の先を見て歩き、作品が画面の端へ寄る分だけ、そちらへ向く
    const frame = Math.atan2(
      stop.halfWidthCm,
      Math.hypot(room.x - from.x, room.z - from.z),
    );
    const halfFov = halfFovNow();
    let slack =
      Math.max(
        0,
        Math.min(
          halfFov - mix(OFF_CENTER_FROM),
          halfFov * FRAME_WITHIN - frame,
          OFF_CENTER_MOST,
        ),
      ) *
      smoothstep(...CENTER_GOAL_CM, route.length - d) *
      w.onGoal;
    const aside = toGoal - ahead;
    // 線の先が、向いてきた側から見て作品の向こうにあるときは、作品を大きく通り越さない（通り越すと、戻る動きになる）
    if (aside * w.foundSide < 0) slack *= PAST_GOAL;
    const toward =
      slack > 1e-4 ? aside - slack * Math.tanh(aside / slack) : aside;
    return ahead + toward * w.onGoal;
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
    // 歩いている途中で行き先を変えたら、少し待つ（すぐにまた変えると、敷居が見えてから戻すことになる）
    const changed = w.routeAt > w.setOffAt && w.time - w.routeAt < SETTLED_S;
    const x = w.turned ? turnPoint(room.copy(pointAt)).x : pointAt.x;
    const z = w.turned ? room.z : pointAt.z;
    const facing = yaw + (w.turned ? PI : 0);
    // 止まらずに隣の部屋を通り抜けるときは、これからくぐる敷居がずっと見えている。離れているうちは、敷居の先に
    // 正面の壁しか見えず、展示室の写し（NextRoom.tsx）と見分けが付かないので、見えていてもよい
    const ahead = next ? path.sillAt(next.s).z : null;
    const aheadZ =
      ahead !== null && w.turned ? NEAR_SILL_Z + FAR_SILL_Z - ahead : ahead;
    const seen = (z > NEAR_SILL_Z ? [NEAR_SILL_Z, FAR_SILL_Z] : [NEAR_SILL_Z])
      .filter(
        (sill) =>
          z < NEAR_SILL_Z ||
          aheadZ === null ||
          Math.abs(sill - aheadZ) > 1 ||
          Math.abs(sill - z) < SILL_COPY_CM,
      )
      .flatMap((sill) =>
        [-1, 0, 1].map((side) =>
          Math.atan2((side * DOORWAY.width) / 2 - x, sill - z),
        ),
      )
      .some((to) => Math.abs(wrapAngle(to - facing)) < SILL_UNSEEN);
    const inSill =
      Math.min(Math.abs(z - NEAR_SILL_Z), Math.abs(z - FAR_SILL_Z)) <
      IN_SILL_CM;
    // 次の敷居の手前まで来たら、見えていても回す。着いたときは、作品へ向き直って敷居が見えなくなるのを待つ
    const late = next
      ? next.d - w.d < TURN_ROOM_BY_CM
      : !seen && w.d === w.route?.length;
    if ((seen || inSill || changed) && !late) return;
    w.turned = turned;
    w.roomTurned = roomTurned;
  };

  const setOff = (pose: BodyPose) => {
    w.speed = WALK_SPEED * (1 + (rand() * 2 - 1) * SPEED_JITTER);
    // 今の体の位置と頭の向きから始める
    const { turned } = w;
    w.point.copy(pose.position).setY(0);
    if (turned) turnPoint(w.point);
    head.yaw = wrapAngle(pose.yaw + (turned ? PI : 0));
    head.rate = pose.yawRate;
    head.accel = 0;
    w.pitch = pose.pitch;
    w.pitchRate = pose.pitchRate;
    w.stoodYaw = head.yaw;
    w.eyeRef = { x: Math.sin(head.yaw), z: Math.cos(head.yaw) };
    const flip = turned ? -1 : 1;
    w.velocity = { x: pose.velocity.x * flip, z: pose.velocity.z * flip };
    w.carryY = pose.position.y - eyeY;
    w.carryRoll = pose.roll;
    // 立った姿勢から 1 歩目を踏み出す（踏み出す足は、前に止まったときの続き）
    w.phase = Math.ceil(w.phase) + FIRST_STEP_PHASE;
    w.setOffAt = w.time;
    focus.reset(pose.position.x, pose.position.z, pose.yaw);
  };

  const depart = (target: number, pose: BodyPose) => {
    const { walking } = w;
    if (!walking) setOff(pose);
    w.target = target;
    w.brake = null;
    w.walking = true;
    plan(walking);
  };

  // 次へ（1）・戻る（-1）。止まっているなら隣の作品へ。同じ向きに歩いているなら、さらに先の作品へ。
  // 逆向きなら、いま歩いている区間の、後ろの作品へ戻る
  const request = (direction: 1 | -1, pose: BodyPose) => {
    const moving = w.walking ? Math.sign(w.target - w.s) : 0;
    // 歩き出した直後（まだ作品の前にいる）に逆を押したら、その作品へ戻る
    const passed =
      moving && Math.abs(w.target - w.s) > 2 ? w.s + moving * 0.6 : w.s;
    depart(
      nextStop(moving === direction ? w.target : passed, direction).s,
      pose,
    );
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
      const desired =
        w.speed *
        smoothstep(...SET_OFF_S, since) *
        route.paceAt(w.d + w.v * PACE_AHEAD_S);
      // 急に引き返すときは、足を踏ん張って速さを落としてから回る
      const slowing = w.v > SHARP_FROM * desired ? SHARP_DECEL : ACCEL;
      const command = Math.min(ACCEL, Math.max(-slowing, (desired - w.v) * 4));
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
    const s = route.at(w.d, point);
    // 画角は歩き出してからゆっくり広げ、着くまでに元に戻す（絵の前に立った構図は変えない）
    const wide =
      view.widenDeg *
      smoothstep(0, WIDEN_BACK_CM, left) *
      smoothstep(...WIDEN_S, since);
    w.widen += (wide - w.widen) * (1 - Math.exp(-WIDEN_RATE * dt));
    const heading = route.yawAt(w.d);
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
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    sway.set(
      fx * gait.forward - fz * gait.right,
      gait.up,
      fz * gait.forward + fx * gait.right,
    );
    // 引き返すと、進む向きと速さが一度に変わる。揺れの差は、少しずつ消す
    if (w.carrySway) w.swayFrom.copy(w.carrySway).sub(sway);
    w.carrySway = null;
    sway.addScaledVector(
      w.swayFrom,
      1 - smoothstep(0, SWAY_CARRY_S, w.time - w.routeAt),
    );
    w.sway.copy(sway);
    body.set(
      point.x + sway.x,
      eyeY + sway.y + w.carryY * keep,
      point.z + sway.z,
    );
    // 頭を回した分だけ、目の位置が首の軸のまわりを動く。立ち止まるまでに、その作品の正面の位置に合わせる
    const goalIndex = indexAt(path, w.target);
    const goal = stops[goalIndex];
    const facing = facingAt(w.target);
    const settle =
      1 - smoothstep(0, Math.min(EYE_REF_WITHIN_CM, route.length), left);
    w.eyeRef = {
      x: w.eyeFrom.x + (Math.sin(facing) - w.eyeFrom.x) * settle,
      z: w.eyeFrom.z + (Math.cos(facing) - w.eyeFrom.z) * settle,
    };
    // 頭の向き: 線の先を追う。歩き出しは、見ていた絵から少しずつ離れる
    if (direction !== 0) w.heading = direction;
    // 敷居から展示室へ入ったら、脇の壁の絵から順に見ていく
    const lastSill = route.sills[route.sills.length - 1];
    if (
      !w.sweep &&
      lastSill &&
      !inNext(w.target) &&
      w.d > lastSill.d + ENTERED_CM
    ) {
      const side = Math.sign(
        route.at(lastSill.d + SIDE_AFTER_CM, room) && room.x,
      );
      w.sweep = sweepWalls(side || 1);
      w.sweepAt = w.time;
      w.goalYaw = null;
      if (!w.sweep) w.reached = 1;
    }
    const { sweep } = w;
    // 敷居から隣の部屋へ入ったら、行く先の手前まで、隣の絵を見る
    const inside =
      lastSill && inNext(w.target) && !route.short
        ? w.d - lastSill.d + BEFORE_SILL_CM
        : -1;
    const beside = inside > 0 ? besideYaw(goal) : null;
    const hold =
      beside === null
        ? 0
        : smoothstep(0, 120, inside) * smoothstep(...TO_GOAL_CM, left);
    if (beside !== null) w.reached = 1 - smoothstep(...TO_GOAL_CM, left);
    const entered =
      sweep && lastSill ? smoothstep(0, ENTER_LOOK_S, w.time - w.sweepAt) : 1;
    const to =
      left === 0 || route.short
        ? facing
        : sweep
          ? entered < 1
            ? blendYaw(
                lookYaw(route, w.d, point),
                sweepYaw(sweep, route, w.d, point),
                entered,
              )
            : sweepYaw(sweep, route, w.d, point)
          : blendYaw(lookYaw(route, w.d, point), beside ?? 0, hold);
    // 途切れずに続く角度で比べる: 曲がる線では進む向きから、寄るだけのときは今の向きから
    const base = route.short ? w.yawFrom : heading;
    const wantYaw =
      w.yawFrom +
      (base + wrapAngle(to - base) - w.yawFrom) *
        (sweep ? 1 : smoothstep(0, w.lookAwayS, w.time - w.routeAt));
    const [eyeX, eyeZ] = eyeShift(w.eyeRef, head.yaw);
    body.x += eyeX;
    body.z += eyeZ;

    // 見つけた作品は、遅れずに追う。歩いて作品の向きが変わる分だけ先を、見たい向きとして渡す（足りないと、画面の
    // 端で切れる。見たい向きそのものの速さを使うと、見つけて向き直る勢いまで足されて、行き過ぎてから戻る）
    room.set(...goal.frame.center);
    if (path.turnedAt(w.target)) turnPoint(room);
    const goalYaw = Math.atan2(room.x - point.x, room.z - point.z);
    // 壁の上を進む視線も、同じように遅れずに追う
    const follow = sweep || beside !== null ? wantYaw : goalYaw;
    if (dt > 0) {
      const rate =
        w.goalYaw === null || left === 0
          ? 0
          : wrapAngle(follow - w.goalYaw) / dt;
      w.goalRate +=
        (rate - w.goalRate) * (1 - Math.exp(-GOAL_RATE_FOLLOW * dt));
      w.goalYaw = follow;
    }
    advanceHead(
      head,
      wantYaw +
        (w.goalRate / GAIN) *
          (sweep
            ? smoothstep(...FOLLOW_SWEEP_S, w.time - w.routeAt)
            : w.onGoal),
      w.phase,
      dt,
      w.leaving !== null && w.d < w.leaving ? TURN_OUT_RATE : undefined,
    );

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
    out.widen = w.widen;
    out.roll = gait.roll * rad + bank(speed, head.rate) + w.carryRoll * keep;

    // 行く先の作品が見えたら、頭もそちらへ向ける（次のフレームから）
    const [goalX, , goalZ] = goal.frame.center;
    const sight = goalFrom(
      { x: goalX, z: goalZ, yaw: goal.frame.yaw },
      out.position.x,
      out.position.z,
      out.yaw,
      w.roomTurned,
    );
    // 敷居から入ったら、途中の壁の前を通り終えるまでは、進む先を見る
    const arriving =
      route.sills.length === 0 ||
      left < (inNext(w.target) ? TO_GOAL_CM[1] : mix(CATCH_CM));
    const seen =
      w.onGoal > 0.02 || (arriving && sight !== null && sight.angle < SPOTTED)
        ? 1
        : 0;
    if (seen && w.foundSide === 0)
      w.foundSide = Math.sign(wrapAngle(goalYaw - head.yaw)) || 1;
    w.onGoal += (seen - w.onGoal) * (1 - Math.exp(-TURN_TO_GOAL_RATE * dt));

    // ピント
    const sill = route.sills.find(({ d }) => d > w.d);
    focus.step(
      {
        x: out.position.x,
        z: out.position.z,
        headYaw: out.yaw,
        wantYaw: wantYaw + turnYaw,
        goal,
        goalIndex,
        gazeAngle: view.gazeAngle,
        roomTurned: w.roomTurned,
        toSill: sill ? sill.d - w.d : null,
        since,
        left,
        reached: w.reached,
      },
      dt,
    );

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
      w.widen < 0.02 &&
      Math.abs(head.rate) + Math.abs(w.pitchRate) < 0.01
    ) {
      w.walking = false;
      w.widen = 0;
      out.widen = 0;
      out.arrived = goalIndex;
      out.approaching = goalIndex;
      focus.out.around = 0;
      focus.out.point.set(...goal.frame.center);
    }
    return out;
  };

  return {
    path,
    state: w,
    head,
    focus: focus.out,
    step,
    request,
    goTo,
    // 画面の形が変わったとき（端末を回したときなど）
    setAspect(value: number) {
      if (value === viewAspect) return;
      viewAspect = value;
      view = screenView(value);
    },
    // 隣の部屋を回しておくか（lib/nextRoom.ts）
    roomTurned: () => w.roomTurned,
    turned: () => w.turned,
    goalIndex: () => indexAt(path, w.target),
  };
}
