import { wrapAngle } from "./motion";

// 歩く人の頭の向き（TourCamera）。見たい向きを毎フレーム受け取り、人が体ごと向きを変えるときの速さで追う。
//
// 以前は、決めた時間の曲線で「その場で回る → 歩き出す」と順に動かしていて、三脚の上でカメラを振る動きに見えた（2026-12-29）。
// 人が後ろの出入り口へ向かうときは、足を踏み替えながら回る。
// - 回る速さは、始めの半歩で上がり、大きく回る間はほぼ一定で、向きが合うにつれて長く尾を引いて緩む（始めと終わりは対称でない）
// - 踏み替えごとに、回る速さがわずかに上下する（足が浮いている間に腰が回り、両足が着くと緩む）
// - 目は首の軸より前にあるので、頭を回すと目の位置も弧を描いて動く
// 歩きながらの小さな向き直りも、振り返りも、同じ式で動く

// 体ごと回る速さの上限（ラジアン/秒）
const MAX_RATE = (64 * Math.PI) / 180;
// ずれに対する回る速さ（1 秒あたり）。大きいほど早く向き終える
const GAIN = 2.3;
// 回る速さの上がり方の上限（ラジアン/秒²）と、その変わり方をならす時間（秒）
const MAX_ACCEL = (125 * Math.PI) / 180;
const ACCEL_SMOOTH_S = 0.12;
// 速さを目標へ合わせる速さ（1 秒あたり）
const RATE_FOLLOW = 7;
// 踏み替えごとの、回る速さの上下（割合）
const STEP_PULSE = 0.16;
// 首の軸から目までの、前への距離（cm）
const EYE_FORWARD_CM = 9;
// 回るとき、歩数を進める量: この角度（ラジアン）を回るごとに 1 歩、踏み替える
const TURN_PER_STEP = (42 * Math.PI) / 180;
// 曲がる内側へ頭が傾く割合（体は遠心力の分だけ傾くが、頭は水平に近く保たれる）
const BANK_SHARE = 0.2;
const GRAVITY_CM = 981;

export type HeadTurn = { yaw: number; rate: number; accel: number };

// want: 見たい向き。phase: 歩数（lib/tour/gait.ts。整数の所で両足が着く）
export function advanceHead(
  head: HeadTurn,
  want: number,
  phase: number,
  dt: number,
) {
  // フレームの間隔が乱れても同じ動きになるように、細かく刻む
  const n = Math.max(1, Math.ceil(dt / 0.006));
  const h = dt / n;
  for (let i = 0; i < n; i++) {
    const error = wrapAngle(want - head.yaw);
    const pulse = 1 - STEP_PULSE * Math.cos(2 * Math.PI * phase);
    const rate = MAX_RATE * Math.tanh((error * GAIN) / MAX_RATE) * pulse;
    const accel = Math.min(
      MAX_ACCEL,
      Math.max(-MAX_ACCEL, (rate - head.rate) * RATE_FOLLOW),
    );
    head.accel += (accel - head.accel) * (1 - Math.exp(-h / ACCEL_SMOOTH_S));
    head.rate += head.accel * h;
    head.yaw = wrapAngle(head.yaw + head.rate * h);
  }
}

// 頭の向きが from（床の上のベクトル）から yaw に変わったことで、目が動いた量（cm、床の上の x と z）
export function eyeShift(
  from: { x: number; z: number },
  yaw: number,
): [number, number] {
  return [
    EYE_FORWARD_CM * (Math.sin(yaw) - from.x),
    EYE_FORWARD_CM * (Math.cos(yaw) - from.z),
  ];
}

// 体を回すのに踏み替える歩数（1 秒あたり）
export function turnSteps(rate: number): number {
  return Math.abs(rate) / TURN_PER_STEP;
}

// 曲がりながら歩くときの、頭の傾き（ラジアン。左へ曲がるときに左へ）
export function bank(speed: number, rate: number): number {
  return BANK_SHARE * Math.atan((speed * rate) / GRAVITY_CM);
}
