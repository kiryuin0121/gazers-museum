import { wrapAngle } from "./motion";

// 行く先までの、頭の向きの計画。歩き出すときに、道筋の上の一定の間隔ごとの見たい向きを一度に求め、
// 小さな行きつ戻りつを取り除く。
//
// 毎フレーム、見る点の向きをそのまま追うと、見る点が壁の角や道筋の曲がりを過ぎるたびに、頭が一瞬だけ
// 逆へ振れて戻る（main で「一瞬だけ左にふらつく」と指摘された動き。2026-12-29）。
// 人の頭は、着く所が分かっていれば、途中の小さな向きの違いには付き合わない

// これより小さい行きつ戻りつは取り除く（ラジアン）
const WAVER = (15 * Math.PI) / 180;
// 残った曲がり角をならす幅（点の数の標準偏差）
const SMOOTH_POINTS = 9;

// 折れ線 y から、振れ幅が limit より小さい往復を除いた、折り返しの点の番号（両端を含む）
function turningPoints(y: number[], limit: number): number[] {
  const at = [0];
  for (let i = 1; i < y.length - 1; i++) {
    const before = y[i] - y[at[at.length - 1]];
    const after = y[i + 1] - y[i];
    if (before * after < 0) at.push(i);
  }
  at.push(y.length - 1);
  while (at.length > 2) {
    let smallest = 0;
    let size = Number.POSITIVE_INFINITY;
    for (let k = 0; k + 1 < at.length; k++) {
      const d = Math.abs(y[at[k + 1]] - y[at[k]]);
      if (d < size) {
        size = d;
        smallest = k;
      }
    }
    if (size >= limit) break;
    // 端の点は残し、間の折り返しだけを消す
    if (smallest === 0) at.splice(1, 1);
    else if (smallest === at.length - 2) at.splice(smallest, 1);
    else at.splice(smallest, 2);
  }
  return at;
}

// from: 今の頭の向き。wants: 今の所から行く先までの、見たい向き。
// from から途切れずに続く角度で返す（最後の値は変えない）
export function planHeading(from: number, wants: number[]): number[] {
  const y: number[] = [];
  let last = from;
  for (const want of wants) {
    last += wrapAngle(want - last);
    y.push(last);
  }
  // 真後ろへ振り返るときは、その後に曲がる側から回る（逆から回ると、回りきった後に大きく戻る）
  const first = y[0] - from;
  const rest = y[y.length - 1] - y[0];
  if (Math.abs(first) > (150 * Math.PI) / 180 && first * rest < 0) {
    const whole = -Math.sign(first) * 2 * Math.PI;
    for (let i = 0; i < y.length; i++) y[i] += whole;
  }
  // 今の向きも含めて折り返しを探す（向き直りの行きすぎも除く）
  const all = [from, ...y];
  const at = turningPoints(all, WAVER);
  const flat = [...all];
  for (let k = 0; k + 1 < at.length; k++) {
    const [a, b] = [at[k], at[k + 1]];
    const up = Math.sign(all[b] - all[a]) || 1;
    // 前からの最大と、後ろからの最小の平均は、増え続ける（減り続ける）
    const ahead = all.slice(a, b + 1);
    for (let i = 1; i < ahead.length; i++)
      ahead[i] = up * Math.max(up * ahead[i], up * ahead[i - 1]);
    const back = all.slice(a, b + 1);
    for (let i = back.length - 2; i >= 0; i--)
      back[i] = up * Math.min(up * back[i], up * back[i + 1]);
    for (let i = 0; i < ahead.length; i++) {
      const mean = (ahead[i] + back[i]) / 2;
      flat[a + i] =
        up * Math.min(up * all[b], Math.max(up * all[a], up * mean));
    }
  }
  const plan = flat.slice(1);
  const n = plan.length;
  const reach = SMOOTH_POINTS * 3;
  const end = plan[n - 1];
  return plan.map((_, i) => {
    let sum = 0;
    let weight = 0;
    for (let k = -reach; k <= reach; k++) {
      const j = i + k;
      // 始めは今の値のまま、終わりは着く向きで点対称に続ける（着く向きが変わらない）
      const value =
        j < 0
          ? plan[0]
          : j < n
            ? plan[j]
            : 2 * end - plan[Math.max(0, 2 * (n - 1) - j)];
      const w = Math.exp(-(k * k) / (2 * SMOOTH_POINTS * SMOOTH_POINTS));
      sum += value * w;
      weight += w;
    }
    return sum / weight;
  });
}
