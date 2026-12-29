// 歩く人の頭の動きの、体への現れ方（lib/tour/walker.ts）。頭の向きそのものは lib/tour/person.ts が決める
// - 体を回すときは、足を踏み替える
// - 目は首の軸より前にあるので、頭を回すと目の位置も弧を描いて動く

// 首の軸から目までの、前への距離（cm）
const EYE_FORWARD_CM = 9;
// 回るとき、歩数を進める量: この角度（ラジアン）を回るごとに 1 歩、踏み替える
const TURN_PER_STEP = (42 * Math.PI) / 180;
// 曲がる内側へ頭が傾く割合（体は遠心力の分だけ傾くが、頭は水平に近く保たれる）
const BANK_SHARE = 0.2;
const GRAVITY_CM = 981;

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
