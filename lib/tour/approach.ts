// 絵に近寄る動き（StandingViewer）の計画と、時刻ごとの値。描画に依存しない計算なので、bun で検査できる。
//
// 2026-12-29 に作り直した。以前は「体重を移す → 2〜3 歩 → 止まる → 間を置いて身を乗り出す」と動きを並べていて、
// 止まるたびに次の動きが始まり、くどく見えた。絵に引かれて歩み寄る人の動きは、切れ目の無い 1 つの動き:
// - 静かに動き出し、早めに一番速くなって、残りの半分以上をかけてゆっくり止まる（始めと終わりは対称でない）
// - 歩は進んだ距離で決まる。頭の上下・左右は速さに比例し、止まるにつれて消える。止まった後に足す動きは無い
// 見る先に視線を留めるので、揺れは画面ではほとんど見えない（額縁の縁と壁がわずかに動く）

// 前への速さの形 u^RISE × (1 − u)^FALL（u は時間の割合 0〜1）
const RISE = 1.6;
const FALL = 2.2;
// 前への速さの最大（cm/s）と、動く時間の下限（秒）
const PEAK_SPEED = 48;
const MIN_WALK_S = 2;
// 歩幅の目安（cm）
const STEP_CM = 36;
// 一番速いときの頭の上下・左右（cm）と傾き（度）、毎回の揺らぎ（割合）
const BOB_CM = 0.7;
const SWAY_CM = 0.8;
const ROLL_DEG = 0.1;
const AMP_JITTER = 0.15;
const PACE_JITTER = 0.06;
// 進み方の表の細かさ
const SAMPLES = 256;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
// 最小ジャークの形（0〜1）
export const minJerk = (x: number) => {
  const t = clamp01(x);
  return t * t * t * (10 - 15 * t + 6 * t * t);
};
// 速さの形（最大が 1）
const PEAK_AT = RISE / (RISE + FALL);
const speedShape = (u: number) =>
  (clamp01(u) / PEAK_AT) ** RISE * (clamp01(1 - u) / (1 - PEAK_AT)) ** FALL;

// 時間を SAMPLES 等分した時刻での、進んだ割合と、速さの平均（最大に対する割合）
const { progress: PROGRESS, mean: MEAN_SPEED } = (() => {
  const progress = new Float64Array(SAMPLES + 1);
  for (let i = 1; i <= SAMPLES; i++)
    progress[i] = progress[i - 1] + speedShape((i - 0.5) / SAMPLES);
  const total = progress[SAMPLES];
  return { progress: progress.map((p) => p / total), mean: total / SAMPLES };
})();

export type ApproachPlan = {
  // 歩いて寄る距離（cm）、歩数、かける時間（秒）
  distance: number;
  steps: number;
  walkS: number;
  // 1 歩目に体が寄る側（右が正）
  stance: 1 | -1;
  // 頭の上下・左右の大きさ（cm）
  bobCm: number;
  swayCm: number;
};

export type ApproachSample = {
  // 寄る距離のうち進んだ割合（0〜1）
  forward: number;
  // 横（cm、右が正）・上下（cm）・傾き（度）の揺れ
  sway: number;
  bob: number;
  roll: number;
  done: boolean;
};

export function planApproach(
  distance: number,
  rand: () => number = Math.random,
): ApproachPlan {
  const jitter = (amount: number) => 1 + (rand() * 2 - 1) * amount;
  return {
    distance,
    steps: Math.max(1, Math.round(distance / STEP_CM)),
    walkS: Math.max(
      MIN_WALK_S,
      (distance / (PEAK_SPEED * MEAN_SPEED)) * jitter(PACE_JITTER),
    ),
    stance: rand() < 0.5 ? 1 : -1,
    bobCm: BOB_CM * jitter(AMP_JITTER),
    swayCm: SWAY_CM * jitter(AMP_JITTER),
  };
}

function forwardAt(plan: ApproachPlan, t: number) {
  const f = clamp01(t / plan.walkS) * SAMPLES;
  const i = Math.min(SAMPLES - 1, Math.floor(f));
  return PROGRESS[i] + (PROGRESS[i + 1] - PROGRESS[i]) * (f - i);
}

// 時刻 t までに着いた足の数（足音に使う）
export function landedSteps(plan: ApproachPlan, t: number): number {
  return Math.floor(forwardAt(plan, t) * plan.steps + 1e-9);
}

export function sampleApproach(plan: ApproachPlan, t: number): ApproachSample {
  const forward = forwardAt(plan, t);
  const phase = forward * plan.steps;
  // 揺れは速さに比例する。短い距離をゆっくり寄るときは、その分小さい
  const amount =
    speedShape(t / plan.walkS) *
    Math.min(1, plan.distance / (plan.walkS * MEAN_SPEED) / PEAK_SPEED);
  const side = Math.floor(phase) % 2 === 0 ? plan.stance : -plan.stance;
  const sway = side * Math.sin(Math.PI * (phase % 1)) * amount;
  return {
    forward,
    sway: plan.swayCm * sway,
    // 両足が着く所で一番低い
    bob: -plan.bobCm * amount * Math.cos(Math.PI * phase) ** 2,
    roll: ROLL_DEG * sway,
    done: t >= plan.walkS,
  };
}
