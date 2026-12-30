import { CatmullRomCurve3, Vector3 } from "three/webgpu";
import { FAR_SILL_Z, NEAR_SILL_Z, TURN_CENTER_Z } from "@/lib/nextRoom";
import { mod } from "./motion";
import { PERIMETER, perimeterPoint, type TourStop } from "./stops";

// 展示室と隣の部屋を一周する歩く道筋（段階 5b。隣の部屋へのループは 2026-12-29）。
// 床の上の 1 本の曲線で、各作品の鑑賞位置を通る。作品の前後は「一歩下がりながら横へ」の点、
// 部屋の角は丸く曲がる点、敷居は真ん中の点を置く。歩く = 曲線の上の位置（弧長 s、cm）を進めること
//
// 一続きの座標: 隣の部屋の奥の敷居の先は、部屋の真ん中を軸に 180° 回した展示室（lib/nextRoom.ts）。
// 道筋は、回した先へそのまま続く曲線として作る。一周すると、始めの曲線を 180° 回した所に来る。
// 歩く計算（速さ、首の向き、ずれ）はこの座標で行い、画面に出す所で turnedAt の分だけ回して部屋の座標に直す

// 作品の前後の点: 鑑賞位置から横へ、少し下がった所
const STEP_ASIDE_CM = 90;
const STEP_BACK_CM = 45;
// 隣の部屋の並んだ 2 枚の間は、壁に沿ってほぼまっすぐ歩く。真ん中で下がる分（cm）
// （前後の点を 45cm 下げていたときは、部屋の内側へ湾曲して見えた。2026-12-29 の指摘）
const BESIDE_BACK_CM = 14;
// 敷居の側の点: 鑑賞位置から、敷居の真ん中へまっすぐ向かった所
const TOWARD_DOOR_CM = 95;
// 部屋の角で、壁から離れて歩く距離
const CORNER_CLEARANCE_CM = 230;
// 敷居は、行く先へ向かうゆるい弧のままくぐる（前後に点を置いて固定すると、敷居の直前と直後で進む向きが
// 小刻みに左右へ揺れた）。弧は入口の片側へ寄るので、その分のこの割合だけ、この広がり（cm）で中央へ寄せる
const SILL_CENTERING = 0.5;
const SILL_CENTERING_CM = 180;
// 弧長の表の細かさ
const SAMPLES = 4000;
// 道筋をならす（2026-12-11）。部屋の角の点と、作品の脇の点が近いと、曲線が角で折れていた（曲がりの半径 10cm 前後）。
// 人は角を、ある程度の半径で回る。細かく打った点の列を、隣の点の平均へ寄せる操作を繰り返してならす。
// 作品の鑑賞位置の近く（PIN_CM まで）は動かさず、そこから PIN_RAMP_CM かけて、ならす強さを上げる
// （急に切り替えると、その境目で折れる）
const SMOOTH_STEP_CM = 5;
const SMOOTH_ITERATIONS = 600;
const PIN_CM = 25;
const PIN_RAMP_CM = 140;
// 作品の位置にちょうど居るときの、弧長の誤差の幅（cm）
const AT_STOP_CM = 1e-3;

export type TourPath = {
  length: number;
  // 各作品の鑑賞位置の弧長（stops と同じ順に増える）と、手前・奥の敷居の弧長
  stopS: number[];
  sillS: number[];
  // 弧長 s の点（一続きの座標の、床の上の x、z）。s は一周の長さを超えてもよい
  pointAt(s: number, out?: Vector3): Vector3;
  // 弧長 s の進む向き（一続きの座標の、床の上の単位ベクトル）
  tangentAt(s: number, out?: Vector3): Vector3;
  // 弧長 s で、一続きの座標が部屋の座標から 180° 回っているか。隣の部屋の最後の作品の前を過ぎた所で入れ替わる
  turnedAt(s: number): boolean;
  // 弧長 s で、隣の部屋を回しておくか（奥の敷居を展示室の入口に重ねるか）
  roomTurnedAt(s: number): boolean;
  // s から direction の向きに、次の敷居までの距離（cm）
  toSill(s: number, direction: number): number;
};

// 隣の部屋の真ん中を軸に 180° 回す（2 回で元に戻る）
export function turnPoint(p: Vector3): Vector3 {
  return p.set(-p.x, p.y, 2 * TURN_CENTER_Z - p.z);
}

// 作品の前後の点と鑑賞位置（部屋の座標）
function stopPoints(
  stop: TourStop,
  // 前・後の区間が、敷居をまたぐか
  doorBefore: boolean,
  doorAfter: boolean,
): Vector3[] {
  const { center, yaw } = stop.frame;
  const d = stop.viewingDistance;
  // 手前（壁から離れる向き）と、壁を向いて右
  const out = [Math.sin(yaw), Math.cos(yaw)];
  const right = [Math.cos(yaw), -Math.sin(yaw)];
  const at = (along: number, away: number) =>
    new Vector3(
      center[0] + right[0] * along + out[0] * away,
      0,
      center[2] + right[1] * along + out[1] * away,
    );
  const stand = at(0, d);
  const towardDoor = new Vector3(0, 0, NEAR_SILL_Z)
    .sub(stand)
    .setLength(TOWARD_DOOR_CM)
    .add(stand);
  return [
    doorBefore ? towardDoor : at(-STEP_ASIDE_CM, d + STEP_BACK_CM),
    // 鑑賞位置は、立つ人の視点（StandingViewer）の初期の位置とちょうど同じ点
    stand,
    doorAfter ? towardDoor : at(STEP_ASIDE_CM, d + STEP_BACK_CM),
  ];
}

// 周長の座標 from から to までの間にある、部屋の角の点
function cornerPoints(from: number, to: number): Vector3[] {
  return PERIMETER.walls
    .map(({ start }) => (start < from ? start + PERIMETER.length : start))
    .filter((start) => start > from && start < to)
    .sort((a, b) => a - b)
    .map((start) => {
      const corner = perimeterPoint(start);
      const prev = perimeterPoint(start - 1);
      return new Vector3(
        corner.x + (corner.normal[0] + prev.normal[0]) * CORNER_CLEARANCE_CM,
        0,
        corner.z + (corner.normal[1] + prev.normal[1]) * CORNER_CLEARANCE_CM,
      );
    });
}

export function buildTourPath(stops: TourStop[]): TourPath {
  // 一周分の点を、一続きの座標で順に並べる（最初の作品から、次の周の最初の作品の手前まで）
  const points: Vector3[] = [];
  const stopIndex: number[] = [];
  const sillIndex: number[] = [];
  let turned = false;
  const push = (list: Vector3[]) =>
    points.push(...list.map((p) => (turned ? turnPoint(p) : p)));
  stops.forEach((stop, i) => {
    const next = stops[(i + 1) % stops.length];
    const previous = stops[(i - 1 + stops.length) % stops.length];
    // 隣の部屋の作品は、壁に沿って手前の敷居から奥の敷居へ抜けるので、ふつうの点でよい
    const inGallery = stop.perimeter !== null;
    const [before, stand, after] = stopPoints(
      stop,
      inGallery && previous.perimeter === null,
      inGallery && next.perimeter === null,
    );
    if (inGallery || previous.perimeter !== null) push([before]);
    stopIndex.push(points.length);
    push([stand]);
    if (!inGallery && next.perimeter === null) {
      const { yaw } = stop.frame;
      const middle = stopPoints(next, false, false)[1]
        .add(stand)
        .divideScalar(2);
      middle.x += Math.sin(yaw) * BESIDE_BACK_CM;
      middle.z += Math.cos(yaw) * BESIDE_BACK_CM;
      push([middle]);
    } else push([after]);
    if (stop.perimeter !== null && next.perimeter !== null) {
      const end =
        next.perimeter +
        (next.perimeter < stop.perimeter ? PERIMETER.length : 0);
      push(cornerPoints(stop.perimeter, end));
      return;
    }
    // 隣の部屋の作品どうしは、同じ壁に沿って進む
    if (stop.perimeter === null && next.perimeter === null) return;
    // 敷居をまたぐ: 隣の部屋へ入るのは手前の敷居、出るのは奥の敷居
    const sillZ = stop.perimeter !== null ? NEAR_SILL_Z : FAR_SILL_Z;
    sillIndex.push(points.length);
    points.push(new Vector3(0, 0, sillZ));
    if (stop.perimeter === null) turned = true;
  });
  if (!turned) throw new Error("隣の部屋で止まる作品がありません");

  const rough = twistedCurve(points);
  const toS = (i: number) =>
    rough.lengths[Math.round((i / points.length) * SAMPLES)];
  const roughLength = rough.lengths[SAMPLES];
  const pins = stopIndex.map(toS);

  // 細かい点の列にして、作品の前後を固定したままならす
  const count = Math.round(roughLength / SMOOTH_STEP_CM);
  const sampleOf = (i: number) => Math.round((toS(i) / roughLength) * count);
  const dense: Vector3[] = [];
  const strength: number[] = [];
  for (let i = 0; i < count; i++) {
    const s = (i / count) * roughLength;
    dense.push(rough.at(uOf(rough.lengths, s), new Vector3()));
    const nearest = Math.min(
      ...pins.map((pin) => {
        const d = Math.abs(s - pin);
        return Math.min(d, roughLength - d);
      }),
    );
    const t = Math.min(1, Math.max(0, (nearest - PIN_CM) / PIN_RAMP_CM));
    strength.push(t * t * (3 - 2 * t));
  }
  // 作品の鑑賞位置の点は、元の点にちょうど合わせる
  for (const i of stopIndex) dense[sampleOf(i)].copy(points[i]);
  const next = dense.map((p) => p.clone());
  for (let iteration = 0; iteration < SMOOTH_ITERATIONS; iteration++) {
    // 一周の継ぎ目の隣は、180° 回した点
    const before = turnPoint(next[0].copy(dense[count - 1])).clone();
    const after = turnPoint(next[0].copy(dense[0])).clone();
    for (let i = 0; i < count; i++) {
      const a = i > 0 ? dense[i - 1] : before;
      const b = i + 1 < count ? dense[i + 1] : after;
      const k = strength[i];
      next[i].set(
        dense[i].x + ((a.x + b.x) / 2 - dense[i].x) * k,
        0,
        dense[i].z + ((a.z + b.z) / 2 - dense[i].z) * k,
      );
    }
    for (let i = 0; i < count; i++) dense[i].copy(next[i]);
  }
  for (const sill of sillIndex.map(sampleOf)) {
    const shift = dense[sill].x * SILL_CENTERING;
    for (let i = 0; i < count; i++) {
      const d = ((i - sill) * roughLength) / count;
      dense[i].x -=
        shift * Math.exp(-((d / SILL_CENTERING_CM) ** 2)) * strength[i];
    }
  }
  const curve = twistedCurve(dense);
  const { lengths } = curve;
  const length = lengths[SAMPLES];
  // 点 i を通る媒介変数は i / 点の数。弧長の表を引いて、作品の点の弧長にする
  const sOf = (i: number) => {
    const x = (sampleOf(i) / count) * SAMPLES;
    const lo = Math.floor(x);
    return lengths[lo] + (lengths[lo + 1] - lengths[lo]) * (x - lo);
  };
  const stopS = stopIndex.map(sOf);
  const sillS = sillIndex.map(sOf);
  // 隣の部屋の最後の作品の前で回す
  const turnS = stopS[stops.findLastIndex((s) => s.perimeter === null)];
  // その作品を過ぎてから、次の周の最初の作品（入口が背中になる所）まで
  const turnedSpan = stopS[0] + length - turnS;

  return {
    length,
    stopS,
    sillS,
    pointAt: (s, out = new Vector3()) => {
      curve.at(uOf(lengths, mod(s, length)), out);
      return mod(Math.floor(s / length), 2) === 1 ? turnPoint(out) : out;
    },
    tangentAt: (s, out = new Vector3()) => {
      curve.tangent(uOf(lengths, mod(s, length)), out);
      return mod(Math.floor(s / length), 2) === 1 ? out.negate() : out;
    },
    turnedAt: (s) => mod(Math.ceil((s - turnS - AT_STOP_CM) / length), 2) === 1,
    roomTurnedAt: (s) => mod(s - turnS - AT_STOP_CM, length) < turnedSpan,
    toSill: (s, direction) =>
      Math.min(...sillS.map((sill) => mod((sill - s) * direction, length))),
  };
}

// 点の列を通り、一周すると 180° 回った所へ続く曲線。u（0〜1）が一周で、点 i は u = i / 点の数
function twistedCurve(points: Vector3[]) {
  const n = points.length;
  // 端の曲がり方が周の続きと同じになるように、前後に回した点を足す
  const wrap = Math.min(4, n);
  const turnedCopy = (p: Vector3) => turnPoint(p.clone());
  const all = [
    ...points.slice(n - wrap).map(turnedCopy),
    ...points,
    ...points.slice(0, wrap).map(turnedCopy),
  ];
  const curve = new CatmullRomCurve3(all, false, "centripetal");
  const t = (u: number) => (wrap + u * n) / (all.length - 1);
  const at = (u: number, out: Vector3) => curve.getPoint(t(u), out);
  // 弧長の表（u = i / SAMPLES までの長さ）
  const lengths = new Float64Array(SAMPLES + 1);
  const scratch = new Vector3();
  const last = at(0, new Vector3());
  for (let i = 1; i <= SAMPLES; i++) {
    at(i / SAMPLES, scratch);
    lengths[i] = lengths[i - 1] + scratch.distanceTo(last);
    last.copy(scratch);
  }
  return {
    lengths,
    at,
    tangent: (u: number, out: Vector3) =>
      curve.getTangent(t(u), out).setY(0).normalize(),
  };
}

// 弧長 s（0 以上、一周の長さ未満）の媒介変数
function uOf(lengths: Float64Array, s: number): number {
  let lo = 0;
  let hi = SAMPLES;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (lengths[mid] <= s) lo = mid;
    else hi = mid;
  }
  const span = lengths[hi] - lengths[lo] || 1;
  return (lo + (s - lengths[lo]) / span) / SAMPLES;
}
