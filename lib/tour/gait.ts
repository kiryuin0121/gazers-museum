// 歩く人の体の動き。カメラ（頭）の揺れと足音を、同じ重心の動きから決める（2026-12-28 に作り直した）。
//
// 想定する人: 背筋を伸ばして立ち、目の高さ 160cm、脚の長さ約 90cm。革靴。急がず、毎秒 80cm で作品の間を歩く
// 重心: 腰の高さ（床から約 90cm）。立ち足の上を、逆さの振り子のように弧を描いて越えていく
// - 両足が着いている間（歩の境目）: 重心が一番低く、前へ一番速い。後ろ足から前足へ体重が移る
// - 片足で立つ間（歩の中ほど）: 重心が一番高く、一番遅い。体は立ち足の側へ寄る
// 歩幅と歩調は速さで決まる: 人は速さが変わっても「歩幅 ÷ 歩調」をほぼ一定に保つ（walk ratio、成人で約 0.6cm/(歩/分)）。
// ゆっくりなほど小股で間遠になり、止まる直前に小刻みな足踏みにはならない

// 歩幅（cm）÷ 歩調（歩/分）
const WALK_RATIO = 0.62;
const LEG_CM = 90;
// 振り子の弧がそのまま頭に出る量のうち、膝・足首・首が吸収せずに残る割合
const HEAD_BOB_SHARE = 0.5;
// 普通に歩く速さ（cm/s）と、そのときの左右の寄り（cm、片側）、傾き（度）、前後の速さの脈（割合）
const STROLL_SPEED = 80;
const SWAY_CM = 1.6;
const ROLL_DEG = 0.25;
const SURGE = 0.08;
// かかとは、重心が一番低くなる少し前に着く（1 歩に対する割合）
const HEEL_LEAD = 0.07;
// 足音がする最低の速さ（cm/s）。これより遅い足の運びは、体重をそっと移すので音にならない
const SILENT_SPEED = 25;
// 向きを変える足: 小さな円を回るほど、かかとから踏み込まず、足の裏で体を回す。
// 回る半径（cm）がこれより小さければ音はせず、大きければ普通の歩み
const PIVOT_RADIUS_CM: [number, number] = [110, 230];

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

// 速さ（cm/s）に応じた歩幅（cm）。歩幅 = √(walk ratio × 60 × 速さ)。80cm/s で約 55cm、毎分約 88 歩
export function stepLengthCm(speed: number): number {
  return Math.sqrt(WALK_RATIO * 60 * Math.max(0, speed));
}

// 歩いた分だけ歩を進める。phase は歩数（整数の所が、両足が着いて重心が一番低い所）
export function advanceGait(phase: number, speed: number, dt: number): number {
  const step = stepLengthCm(speed);
  return step > 0 ? phase + (speed * dt) / step : phase;
}

// phase が before から after へ進む間に、かかとが着いたか
export function heelLanded(before: number, after: number): boolean {
  return Math.floor(after + HEEL_LEAD) > Math.floor(before + HEEL_LEAD);
}

// 着いた足にかかる勢い（0〜1）。速いほど強く踏み、その場で向きを変えるときは 0。turnRate は体の回る速さ（ラジアン/秒）
export function footfallForce(speed: number, turnRate: number): number {
  if (speed < SILENT_SPEED) return 0;
  const radius = speed / Math.max(1e-3, Math.abs(turnRate));
  return (
    Math.min(1, (speed / STROLL_SPEED) ** 1.3) *
    smoothstep(PIVOT_RADIUS_CM[0], PIVOT_RADIUS_CM[1], radius)
  );
}

export type GaitPose = {
  // 頭の位置のずれ（cm）: 上（立った高さから）、右、前
  up: number;
  right: number;
  forward: number;
  // 傾き（度）
  roll: number;
};

export function gaitPose(phase: number, speed: number): GaitPose {
  const step = stepLengthCm(speed);
  const k = Math.floor(phase);
  const u = phase - k;
  // 振り子の弧の深さ ≈ 歩幅² ÷ (8 × 脚の長さ)。止まれば 0 になり、立った高さに戻る
  const dip = (HEAD_BOB_SHARE * step * step) / (8 * LEG_CM);
  const amount = Math.min(1, speed / STROLL_SPEED);
  // 偶数番目の歩は右足で立つ
  const side = k % 2 === 0 ? 1 : -1;
  const sway = side * Math.sin(Math.PI * u) * amount;
  return {
    up: -dip * Math.cos(Math.PI * u) ** 2,
    right: SWAY_CM * sway,
    // 速さの脈 (1 + SURGE cos 2πu) を足し合わせた、位置のずれ
    forward:
      ((step * SURGE) / (2 * Math.PI)) * Math.sin(2 * Math.PI * u) * amount,
    roll: ROLL_DEG * sway,
  };
}
