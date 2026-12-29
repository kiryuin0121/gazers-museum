import { reversals, smoothstep, wrapAngle } from "./motion";

// 絵から絵へ歩く人（2026-12-30 に作り直した）。描画に依存しない。
//
// 以前は、歩き出す前に、着くまでの一番無理のない道筋と頭の向きを 1 本解いていた。滑らかでも、
// 真後ろの絵の位置を始めから正確に知っていて、向きを合わせきってから進む、機械の動きに見えた。
// いまは、行く先を大まかにしか知らない人を、1/60 秒ずつ動かす:
// - 頭 → 体 → 足の順に動き出す。見えていない所へ向き直るとき、人は 1 度では正確に向けず、足りない角度で
//   何度かに分けて振り向く（Anastasopoulos ら 2009, 2015: 目 0.5 秒、頭 0.6 秒、胴 0.7 秒、足 1.1 秒）
// - 体が回りきる前に歩き出すので、絵の前から弧を描いて離れる
// - 進む向きは、行く先の見える方向へ、曲がる速さを少しずつ変えながら寄っていく（Fajen・Warren 2003 の式）。
//   向きを合わせるのは、行く先が目に入ってから
// - 速さは、曲がるほど、体の向きと進む向きがずれるほど遅くなり、一定にはならない
// 着く位置と向きだけは決まっているので（立つ人の視点へつなぐ）、止まりながら残りの数 cm を合わせる

export type Point = { x: number; z: number };

// 歩き出すときの体
export type Body = Point & {
  // 体の速度（cm/s）と、進む向きの変わる速さ（ラジアン/秒）
  vx: number;
  vz: number;
  turn: number;
  // 頭の向きと、その速さ（ラジアン、ラジアン/秒）
  yaw: number;
  rate: number;
};

export type Errand = {
  body: Body;
  // またぐ敷居: 壁の厚みの真ん中の z と、くぐる向き（z が増える向きが 1）
  sill: { z: number; dir: 1 | -1 } | null;
  // 立つ所、絵の中心、立ったときの向き
  goal: { stand: Point; center: Point; facing: number };
  // ほぼ真後ろへ向き直るとき、回りやすい側（向きの角度が増える側が 1）
  side: 1 | -1;
  // 敷居の柱や壁までの余り（cm）
  clearance(p: Point): number;
};

export type Moment = Body & { speed: number };

export type Walk = {
  duration: number;
  // 見ていた絵から目を離す時刻と、行く先の絵が目に入る時刻（秒）
  leaveAt: number;
  noticeAt: number;
  // 出入り口にピントが合っている間（秒）。頭が先に部屋の中を探し始めても、行く先の絵が見つかるか、
  // 出入り口が視野から外れるまでは合っている。出入り口を通らないときは null
  door: { from: number; to: number } | null;
  at(t: number): Moment;
  // 無理のある度合い（0 なら無理が無い）
  strain: number;
};

const DT = 1 / 60;
const rad = Math.PI / 180;

// ---- 頭 ----
// 目を離す時刻（秒）: 立っていたとき・歩いていたとき
const LEAVE_S: [number, number] = [0.16, 0.34];
const LEAVE_WALKING_S = 0.08;
// 見えている範囲: 頭の向きからこの角度の内にあり、この時間（秒）続けば、行く先に気づく
const NOTICE = 38 * rad;
const NOTICE_S = 0.12;
// 見えていない所へ振り向くとき、足りない角度の割合と上限。1 度に回す角度と、次に回すまでの間（秒）
const SHORT_SHARE: [number, number] = [0.16, 0.34];
const SHORT_MOST = 48 * rad;
const SHIFT: [number, number] = [68 * rad, 100 * rad];
const PAUSE_S: [number, number] = [0.05, 0.3];
// 頭が目標へ寄っていく速さ（臨界減衰のばね、1 秒あたり）の上限と、大きく回すときの一番速い所（ラジアン/秒）
const HEAD_OMEGA = 3;
const HEAD_PEAK = 65 * rad;
// 頭の目標が変わるときのなまり（秒）
const HEAD_SMOOTH_S = 0.13;
// 遠くの絵は、残りを目で見る（頭は進む向きにこの割合だけ残る）
const EYES_SHARE = 0.42;
const EYES_AT_CM: [number, number] = [110, 340];
// 頭が絵から外れる角度の上限。進む向きと絵の向きがこれ以上離れていたら（横を向いて歩く間）、頭も絵へ向ける
const EYES_MOST = 9 * rad;
const EYES_WITHIN: [number, number] = [45 * rad, 95 * rad];
// 歩いている人の頭の、ゆっくりした揺らぎ（ラジアン）
const DRIFT = 2 * rad;

// ---- 足 ----
// 足が出る時刻（秒）
const STEP_S: [number, number] = [0.34, 0.58];
// 絵の前から離れるときの、始めの向き（見ていた向きから、ラジアン）。体はまだ回りきっていない
const PEEL: [number, number] = [76 * rad, 112 * rad];
// 進む向きの直し方（Fajen・Warren 2003）: 減衰、引かれる強さ、距離（m）による弱まり方
const STEER = { b: 3.25, k: 7.5, c1: 0.4, c2: 0.4 };
// 進む向きの、ゆっくりした揺らぎ（ラジアン）。人はまっすぐ歩いているつもりでも、線の上は歩かない
const STRAY = 5 * rad;
const CRUISE: [number, number] = [78, 94];
// 速さの揺らぎ（割合）と、加速・減速（cm/s²）、加速の変わり方（1 秒あたり）
const UNEVEN = 0.09;
const ACCEL: [number, number] = [-75, 70];
const ACCEL_SMOOTH = 5;
// 体（胴）が頭についてくる遅れ（秒）と、体の横や後ろへ進むときの速さの割合
const TRUNK_S = 0.32;
const SIDEWAYS: [number, number] = [35 * rad, 100 * rad];
const SIDEWAYS_PACE = 0.62;
// この速さ（ラジアン/秒）で曲がると、歩く速さが半分になる
const BEND_HALF = 1.5;
// 曲がるときの横向きの加速の上限（cm/s²）と、進む向きが行く先から大きく外れているときの、速さの割合
const LEAN = 88;
const ABOUT: [number, number] = [55 * rad, 135 * rad];
const ABOUT_PACE = 0.7;
// 部屋に入って、行く先を探している間の速さ
const SEARCH_PACE = 0.74;
// 止まるまで（秒）
const STOP_S: [number, number] = [2.6, 3.2];
const SETTLE_S = 0.3;
// 絵にも出入り口にも、少し横を目指して近づき、近くで正面へ寄る（cm。遠いときの大きさと、その距離）。
// 真ん中を目指すと、行く先が画面の真ん中に止まったまま大きくなるだけの、台車のような動きになる
const ASIDE_CM: [number, number] = [45, 95];
const ASIDE_AT_CM: [number, number] = [80, 290];
const FRONT_SHARE = 0.32;
const FRONT_MOST_CM = 110;

// ---- 敷居 ----
// 真ん中からの、通る所のずれ（cm）、まっすぐ通り抜ける前後の幅（cm）、くぐる前に見ている先（cm）
const SILL_OFF_CM = 11;
const SILL_THROUGH_CM = 42;
const SILL_LOOK_CM = 190;
const DOOR_HALF_CM = 75;
// 出入り口の真ん中からこの距離（cm）の内に来たら、次の部屋の中へ目を移して探し始める。
// 敷居までの奥行きだけで測ると、敷居のある壁の絵の前では、出入り口を見る前から中を探してしまう
const PEEK_CM: [number, number] = [100, 160];
// 出入り口の真ん中が、頭の向きからこの角度の内にあれば見えていて、さらにこれだけ外れたら、もう見ていない
const DOOR_SEEN = 42 * rad;
const DOOR_LOST = 8 * rad;

// ---- 選び直し ----
const TRIES = 20;
const ROOM_CM = 47;
const MOST_LEFT_CM = 26;
const MOST_LEFT_YAW = 9 * rad;
const MOST_S = 40;
// 頭の行きつ戻りつと、道筋の曲がる側の入れ替わりの回数の上限（数える大きさはラジアン）、
// 普段の速さで、進む向きから顔が外れてよい角度
const MOST_TURNS = 2;
const TURN_SWING = 7 * rad;
const MOST_BENDS = 3;
const BEND_SWING = 11 * rad;
const MOST_SLIP = 74 * rad;

const bearing = (a: Point, b: Point) => Math.atan2(b.x - a.x, b.z - a.z);
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z);
const ease = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (10 - 15 * t + 6 * t * t);
};

// 今の速度を消していく動き（近寄る途中で歩き出したとき）
const FADE_S = 0.55;

export function planWalk(errand: Errand, rand: () => number): Walk {
  let best: Walk | null = null;
  for (let i = 0; i < TRIES; i++) {
    const walk = simulate(errand, rand);
    if (!best || walk.strain < best.strain) best = walk;
    if (best.strain === 0) break;
  }
  return best as Walk;
}

function simulate(errand: Errand, rand: () => number): Walk {
  const { body, sill, goal, clearance } = errand;
  const between = ([low, high]: [number, number]) =>
    low + rand() * (high - low);
  // なめらかで、くり返さない揺らぎ（おおよそ -1〜1）
  const wander = () => {
    const waves = [0.11, 0.27, 0.46].map((f) => ({
      w: 2 * Math.PI * f * (0.85 + 0.3 * rand()),
      p: rand() * 2 * Math.PI,
    }));
    return (t: number) =>
      0.5 * Math.sin(waves[0].w * t + waves[0].p) +
      0.32 * Math.sin(waves[1].w * t + waves[1].p) +
      0.18 * Math.sin(waves[2].w * t + waves[2].p);
  };
  const [unevenYaw, unevenPace, strayPath] = [wander(), wander(), wander()];
  const startSpeed = Math.hypot(body.vx, body.vz);
  const facingMove =
    Math.sin(body.yaw) * body.vx + Math.cos(body.yaw) * body.vz;
  // 絵に近寄る途中（ゆっくり前へ）は、立っていたとみなす
  const walking = startSpeed > 50 || (startSpeed > 12 && facingMove < 0);
  const side = rand() < 0.7 ? errand.side : (-errand.side as 1 | -1);
  const towardSide = (angle: number) =>
    Math.abs(angle) > 155 * rad && Math.sign(angle) !== side
      ? angle + side * 2 * Math.PI
      : angle;

  let { x, z } = body;
  const [x0, z0] = [x, z];
  let v = walking ? startSpeed : 0;
  let accel = 0;
  let phi = walking ? Math.atan2(body.vx, body.vz) : body.yaw;
  let turn = walking ? body.turn : 0;
  let head = body.yaw;
  let rate = body.rate;
  let trunk = body.yaw;
  let want = head;
  let smoothWant = head;
  let omega = 1.8;
  let started = walking;

  const leaveAt = walking ? LEAVE_WALKING_S : between(LEAVE_S);
  const stepAt = walking ? 0 : Math.max(leaveAt + 0.16, between(STEP_S));
  const cruise = between(CRUISE);
  const stopS = between(STOP_S);
  const lateral = (rand() < 0.5 ? -1 : 1) * between(ASIDE_CM);
  const sillAside = (rand() < 0.5 ? -1 : 1) * between(ASIDE_CM);
  const sillX = (rand() * 2 - 1) * SILL_OFF_CM;
  const front = {
    x: -Math.sin(goal.facing),
    z: -Math.cos(goal.facing),
  };
  const right = { x: front.z, z: -front.x };

  // いま向かっている所を、まだ見つけていない間の、思い込みのずれ（ラジアン）
  let crossed = !sill;
  // 目は、体より先に次の部屋へ入る
  let inside = !sill;
  const peek = between(PEEK_CM);
  let found = false;
  let seenFor = 0;
  let noticeAt = Number.POSITIVE_INFINITY;
  let doorFrom = Number.POSITIVE_INFINITY;
  let doorTo = Number.POSITIVE_INFINITY;
  let doorSeen = false;
  let shift = head;
  let nextShift = leaveAt;
  const doorLook = sill
    ? { x: 0, z: sill.z + sill.dir * SILL_LOOK_CM }
    : goal.center;
  const total = () =>
    towardSide(
      wrapAngle(bearing({ x, z }, inside ? goal.center : doorLook) - head),
    );
  let miss = 0;
  const guess = () => {
    const angle = total();
    miss =
      Math.abs(angle) < NOTICE
        ? 0
        : -Math.sign(angle) *
          Math.min(SHORT_MOST, Math.abs(angle) * between(SHORT_SHARE));
  };
  guess();
  const firstTurn = total() + miss;

  // 行く先の絵が、ここから見えるか（敷居の向こうなら、開口を通して）
  const visible = () => {
    if (crossed || !sill) return true;
    const share = (sill.z - z) / (goal.center.z - z);
    return Math.abs(x + (goal.center.x - x) * share) < DOOR_HALF_CM - 12;
  };
  const inDoor = () =>
    !!sill && Math.abs(z - sill.z) < SILL_THROUGH_CM && Math.abs(x) < 80;

  const list: Moment[] = [];
  let room = Number.POSITIVE_INFINITY;
  let sideways = 0;
  let brake: { t: number; v: number } | null = null;
  let endT = 0;
  for (let i = 0; i * DT < MOST_S; i++) {
    const t = i * DT;
    // 近寄っていた勢いを消す
    const fade = walking ? 1 : Math.min(1, t / FADE_S);
    const left = walking ? 0 : 1 - ease(fade);
    list.push({
      x,
      z,
      vx: Math.sin(phi) * v + body.vx * left,
      vz: Math.cos(phi) * v + body.vz * left,
      turn,
      yaw: head,
      rate,
      speed: 0,
    });
    if (brake && t >= brake.t + stopS + SETTLE_S) {
      endT = t;
      break;
    }
    const here = { x, z };
    const toStand = distance(here, goal.stand);

    // ---- 目に入るか ----
    const toGoal = bearing(here, goal.center);
    if (noticeAt === Number.POSITIVE_INFINITY && t > leaveAt) {
      const off = Math.abs(wrapAngle(toGoal - head));
      seenFor = off < NOTICE && visible() ? seenFor + DT : 0;
      if (seenFor >= NOTICE_S) {
        noticeAt = t;
        omega = Math.min(HEAD_OMEGA, (HEAD_PEAK * Math.E) / Math.max(0.3, off));
      }
    }
    const noticed = t >= noticeAt;
    if (!found && t > leaveAt) {
      const off = Math.abs(
        wrapAngle(bearing(here, inside ? goal.center : doorLook) - head),
      );
      if (off < NOTICE) {
        found = true;
        if (!inside) doorFrom = t;
      }
    }

    // ---- 頭 ----
    if (noticed) {
      // 見つけた絵を見続ける。遠いうちは目で見て、頭は進む向きに少し残る
      const far = EYES_SHARE * smoothstep(...EYES_AT_CM, toStand);
      const lag = wrapAngle(phi - toGoal);
      const square = 1 - smoothstep(20, 90, toStand);
      want =
        toGoal +
        EYES_MOST *
          Math.tanh((lag * far) / EYES_MOST) *
          (1 - smoothstep(...EYES_WITHIN, Math.abs(lag))) +
        wrapAngle(goal.facing - toGoal) * square;
    } else if (found && !inside) want = bearing(here, doorLook);
    else if (t >= nextShift) {
      // 思い込みの方へ、1 度に回せる分だけ振り向く。止まりかけてから、また探す
      const angle = total() + miss;
      const most = between(SHIFT);
      shift = head + Math.sign(angle) * Math.min(most, Math.abs(angle));
      miss *= 0.35;
      const size = Math.abs(shift - head);
      omega = Math.min(HEAD_OMEGA, (HEAD_PEAK * Math.E) / Math.max(0.3, size));
      // 大きく回るときは、頭がほぼ止まってから次を始める（早すぎると、続いて回る台のように見える）。
      // 小さく回るときに止まると、そこに掛かっている絵をちらっと見たように見える
      const rest = Math.abs(firstTurn) > 130 * rad ? 2.9 : 2.3;
      nextShift = t + rest / omega + between(PAUSE_S);
      want = shift;
    }
    const near = smoothstep(40, 200, toStand);
    const aim =
      head +
      (noticed || found ? wrapAngle(want - head) : want - head) +
      DRIFT * unevenYaw(t) * near * smoothstep(20, 60, v);
    smoothWant += (aim - smoothWant) * (1 - Math.exp(-DT / HEAD_SMOOTH_S));
    const pull = omega * omega * (smoothWant - head) - 2 * omega * rate;
    rate += pull * DT;
    head += rate * DT;
    trunk += (head - trunk) * (1 - Math.exp(-DT / TRUNK_S));

    // ---- 進む向き ----
    if (!started && t >= stepAt) {
      started = true;
      const size = Math.min(PEEL[1], Math.max(PEEL[0], Math.abs(firstTurn)));
      phi = body.yaw + (Math.sign(firstTurn) || side) * size;
    }
    let target: Point;
    if (!crossed && sill) {
      const ahead = (sill.z - z) * sill.dir;
      if (ahead < -SILL_THROUGH_CM) {
        crossed = true;
      }
      const doorway = { x: sillX, z: sill.z };
      // 出入り口から目が離れるのは、一度視野に収めてから。斜めに近づくと、向き直る途中ではまだ端にある
      const offDoor = Math.abs(wrapAngle(bearing(here, doorway) - head));
      if (t > doorFrom && offDoor < DOOR_SEEN) doorSeen = true;
      if (
        t > doorFrom &&
        t < doorTo &&
        (noticed || ahead < 0 || (doorSeen && offDoor > DOOR_SEEN + DOOR_LOST))
      )
        doorTo = t;
      if (!inside && (crossed || distance(here, doorway) < peek)) {
        inside = true;
        if (!noticed) {
          found = false;
          nextShift = t;
          guess();
        }
      }
      const out = Math.min(
        95,
        Math.max(0, 0.6 * Math.abs(x - sillX) - 8),
        Math.max(0, ahead * 0.62),
      );
      target =
        ahead < SILL_THROUGH_CM
          ? { x: sillX, z: sill.z + sill.dir * 230 }
          : {
              x: sillX + sillAside * smoothstep(...ASIDE_AT_CM, ahead),
              z: sill.z - sill.dir * out,
            };
    } else {
      const forward = Math.min(FRONT_MOST_CM, FRONT_SHARE * toStand);
      const off = lateral * smoothstep(...ASIDE_AT_CM, toStand);
      target = {
        x: goal.stand.x + front.x * forward + right.x * off,
        z: goal.stand.z + front.z * forward + right.z * off,
      };
    }
    const toTarget = distance(here, target);
    let psi = bearing(here, target);
    // 見つけるまでは、思い込みの向きへ進む
    if (!found && !noticed && crossed === inside) psi += miss;
    psi += STRAY * strayPath(t) * near;
    let error = wrapAngle(psi - phi);
    if (!noticed && !found) error = towardSide(error);
    const pullOn =
      STEER.k * (Math.exp((-STEER.c1 * toTarget) / 100) + STEER.c2);
    const steady = brake ? smoothstep(6, 45, toStand) : 1;
    if (started) {
      turn += (-STEER.b * turn + pullOn * error * steady) * DT;
      const most = LEAN / Math.max(28, v);
      turn = Math.min(most, Math.max(-most, turn));
      phi += turn * DT;
    }

    // ---- 速さ ----
    const slip = Math.abs(wrapAngle(phi - trunk));
    const pace =
      cruise *
      (1 + UNEVEN * unevenPace(t)) *
      (1 - (1 - SIDEWAYS_PACE) * smoothstep(...SIDEWAYS, slip)) *
      (1 - (1 - ABOUT_PACE) * smoothstep(...ABOUT, Math.abs(error))) *
      (1 / (1 + (turn / BEND_HALF) ** 2)) *
      (crossed && sill && !noticed ? SEARCH_PACE : 1);
    if (brake) {
      const u = Math.min(1, (t - brake.t) / stopS);
      v = brake.v * (1 - u * u * (3 - 2 * u));
    } else if (started) {
      const command = Math.min(ACCEL[1], Math.max(ACCEL[0], (pace - v) * 3));
      accel += (command - accel) * (1 - Math.exp(-ACCEL_SMOOTH * DT));
      v = Math.max(0, v + accel * DT);
      if (crossed && noticed && !inDoor() && toStand <= (v * stopS) / 2)
        brake = { t, v };
    }
    x += (Math.sin(phi) * v + body.vx * left) * DT;
    z += (Math.cos(phi) * v + body.vz * left) * DT;
    if (i % 4 === 0) room = Math.min(room, clearance({ x, z }));
    sideways = Math.max(sideways, Math.abs(turn) * v);
  }

  // 着く位置と向きに、止まりながら合わせる
  const last = list[list.length - 1];
  const leftX = goal.stand.x - last.x;
  const leftZ = goal.stand.z - last.z;
  const leftYaw = wrapAngle(goal.facing - last.yaw);
  const from = brake ? brake.t : 0;
  const span = Math.max(DT, endT - from);
  let before = { x: x0, z: z0, yaw: body.yaw };
  list.forEach((m, i) => {
    const w = ease((i * DT - from) / span);
    m.x += leftX * w;
    m.z += leftZ * w;
    m.yaw += leftYaw * w;
    if (i > 0) {
      if (w > 0) {
        m.vx = (m.x - before.x) / DT;
        m.vz = (m.z - before.z) / DT;
        m.rate = (m.yaw - before.yaw) / DT;
      }
    }
    m.speed = Math.hypot(m.vx, m.vz);
    before = m;
  });
  const off = Math.hypot(leftX, leftZ);
  const turns = reversals(
    list.map((m) => m.rate),
    TURN_SWING,
    DT,
  );
  const bends = reversals(
    list.filter((m) => m.speed > 15).map((m) => m.turn),
    BEND_SWING,
    DT,
  );
  const slip = Math.max(
    0,
    ...list
      .filter((m) => m.speed > 63)
      .map((m) => Math.abs(wrapAngle(Math.atan2(m.vx, m.vz) - m.yaw))),
  );
  return {
    duration: endT || MOST_S,
    leaveAt,
    noticeAt: Math.min(noticeAt, endT),
    door: doorFrom < doorTo ? { from: doorFrom, to: doorTo } : null,
    strain:
      (endT ? 0 : 100) +
      Math.max(0, ROOM_CM - room) / 5 +
      Math.max(0, off - MOST_LEFT_CM) / 10 +
      Math.max(0, Math.abs(leftYaw) - MOST_LEFT_YAW) * 5 +
      Math.max(0, sideways - 105) / 20 +
      Math.max(0, turns - MOST_TURNS) +
      Math.max(0, bends - MOST_BENDS) +
      Math.max(0, slip - MOST_SLIP) * 4,
    at: (t) => {
      const q = Math.min(list.length - 1, Math.max(0, t / DT));
      const i = Math.min(list.length - 2, Math.floor(q));
      const u = q - i;
      const [a, b] = [list[i], list[i + 1]];
      const mix = (key: keyof Moment) => a[key] + (b[key] - a[key]) * u;
      return {
        x: mix("x"),
        z: mix("z"),
        vx: mix("vx"),
        vz: mix("vz"),
        turn: mix("turn"),
        yaw: mix("yaw"),
        rate: mix("rate"),
        speed: mix("speed"),
      };
    },
  };
}
