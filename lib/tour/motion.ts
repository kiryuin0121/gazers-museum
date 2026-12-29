// 動きの計算に使う小さな関数（歩く視点と立つ視点で共通）

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

// 角度の差を -π〜π に
export const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

// 負の数でも 0 以上になる余り
export const mod = (a: number, n: number) => ((a % n) + n) % n;

// 臨界減衰のばねを dt 秒進める（厳密解。フレームの間隔が乱れても安定）
export function springStep(
  x: number,
  v: number,
  target: number,
  omega: number,
  dt: number,
) {
  const d = x - target;
  const e = Math.exp(-omega * dt);
  const k = v + omega * d;
  return { x: target + (d + k * dt) * e, v: (v - omega * k * dt) * e };
}

// 回る向きが入れ替わった回数。回る速さの列を足し合わせ、swing より大きく戻ったときだけ数える
export function reversals(rates: number[], swing: number, dt: number): number {
  let count = -1;
  let side = 0;
  let angle = 0;
  // 今の側へ一番進んだ所
  let far = 0;
  for (const rate of rates) {
    angle += rate * dt;
    if (side === 0 ? Math.abs(angle) > swing : (far - angle) * side > swing) {
      side = side === 0 ? Math.sign(angle) : -side;
      far = angle;
      count++;
    } else if (side !== 0) far = side * Math.max(side * far, side * angle);
  }
  return Math.max(0, count);
}
