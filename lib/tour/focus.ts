import { Vector3 } from "three/webgpu";
import { FLOOR_Y, VIEWER_EYE_HEIGHT_CM } from "@/lib/galleryRoom";
import { NEAR_SILL_Z } from "@/lib/nextRoom";
import {
  backdropAhead,
  CLEAR_ANGLE,
  doorAhead,
  eyeYaw,
  FOCUS_RATE,
  goalFrom,
  noticed,
  type Sight,
  wallDistance,
} from "./gaze";
import { smoothstep, wrapAngle } from "./motion";
import type { TourStop } from "./stops";

// 歩く間のピント。いま視線が当たっている所に合わせ、その周りをぼかす（当たっている所の計算は lib/tour/gaze.ts）。
// 目は頭より少し先に行く先へ向く。行く先の作品が見えたら、頭より先に目をそこへ移す

const rad = Math.PI / 180;
const eyeY = FLOOR_Y + VIEWER_EYE_HEIGHT_CM;
// 頭の向きからこの角度（ラジアン）の内に行く先の作品が入ると、目を移し始める。移す速さ（1 秒あたり）
const SPOT_GOAL: [number, number] = [26 * rad, 44 * rad];
const ON_GOAL_RATE = 4;
// 敷居へ向かう間は、出入り口の向こうと、その周りの壁の両方を鮮明に見せる（PEER_AT は 2 つの間のピントの位置）。
// 向こうだけに合わせると鮮明な所が小さな出入り口の中だけになり、壁だけに合わせると行く先がぼける。
// 近づくと、向こうの部屋だけに目を移す: 移し始める・移し終える、敷居までの距離（cm）
const PEER_AT = 0.4;
const PEER_IN_CM: [number, number] = [420, 250];
// 視線が出入り口に入ったとき、向こうの部屋へ合わせていく速さ（1 秒あたり）
const BEYOND_RATE = 4;
// 出入り口から目を離して、近くの絵を見直す速さ（1 秒あたり。壁紙だけが鮮明な間を作らない）
const BACK_RATE = 10;
// 近くの絵へ目を留める速さと、鮮明に見える広さが変わる速さ（1 秒あたり）
const PICTURE_RATE = 13;
const CLEAR_RATE = 5;

// 距離の逆数 from を to へ割合 k だけ寄せる。差ではなく比で寄せる（近い壁から遠い部屋へ目を移すとき、
// 差で寄せると、着く間際だけ極端に遅くなり、画面全体がぼけたままになる）
const approach = (from: number, to: number, k: number) =>
  from * (to / from) ** k;

type FocusInput = {
  // 目の位置（部屋の座標）と、頭の向き、頭が向かおうとしている向き
  x: number;
  z: number;
  headYaw: number;
  wantYaw: number;
  goal: TourStop;
  goalIndex: number;
  // 視線が頭の向きより先へ動く角度の上限（lib/tour/stops.ts の screenView）
  gazeAngle: number;
  roomTurned: boolean;
  // 次にまたぐ敷居までの距離（cm。無ければ null）
  toSill: number | null;
  // 歩き出してからの時間（秒）と、着くまでの距離（cm）
  since: number;
  left: number;
  // 行く先の作品を見てよい割合（0〜1）。壁の絵を順に見て歩く間は、視線がそこに届くまで 0
  reached: number;
};

// ピントの合う所を、毎フレーム計算する。sights: 壁の絵（視線の近くにある絵に、目を留める）
export function createFocus(sights: Sight[]) {
  // 距離は、逆数（1/cm。目の合焦は距離の逆数で変わる）をなめらかに動かす
  const f = {
    focus: 1 / 200,
    // 出入り口の向こうまで見たときの、視線の当たる所まで
    beyond: 1 / 200,
    // 鮮明に見せる奥行きの、手前と奥
    near: 1 / 200,
    far: 1 / 200,
    // 視線の近くに出入り口がある割合、行く先の作品へ目を向けている割合、近くの絵を見ている割合（0〜1）
    door: 0,
    onGoal: 0,
    goal: -1,
    // 行く先の作品の向き（部屋の座標、ラジアン）と、距離の逆数。最後に見えたときの値
    toGoal: 0,
    goalAt: 1 / 200,
    pictures: 1,
    // 視線の周りで鮮明に見える広さ（ラジアン）
    clear: CLEAR_ANGLE,
  };
  const out = {
    // 視線が当たっている点（部屋の座標）と、鮮明に見せる奥行き（目からの距離、cm。手前と奥）
    point: new Vector3(),
    sharp: [200, 200] as [number, number],
    // 視線の周りで鮮明に見せる広さ（cm）と、その外をぼかす割合（0〜1）
    clearCm: 100,
    around: 0,
    // 隣の部屋の奥の戸口の先を、弱いぼけで見せる距離（cm）と割合（lib/tour/gaze.ts の rangeBehind）
    backdrop: { distance: 200, weight: 0 },
  };

  const reset = (x: number, z: number, yaw: number) => {
    const at = 1 / Math.max(30, wallDistance(x, z, yaw, false));
    f.focus = at;
    f.beyond = at;
    f.near = at;
    f.far = at;
    f.door = 0;
    f.onGoal = 0;
    f.pictures = 1;
    f.clear = CLEAR_ANGLE;
    out.backdrop.weight = 0;
  };

  const step = (input: FocusInput, dt: number) => {
    const { x, z, headYaw, wantYaw, goal, roomTurned, gazeAngle } = input;
    const [goalX, , goalZ] = goal.frame.center;
    const seen = goalFrom(
      { x: goalX, z: goalZ, yaw: goal.frame.yaw },
      x,
      z,
      headYaw,
      roomTurned,
    );
    const spotted = seen
      ? (1 - smoothstep(...SPOT_GOAL, seen.angle)) * input.reached
      : 0;
    // 行く先が変わったら、探し直す（前の割合のまま新しい行く先へ向けると、目が一瞬、逆へ振れる）
    if (f.goal !== input.goalIndex) {
      f.goal = input.goalIndex;
      f.onGoal = 0;
    }
    f.onGoal += (spotted - f.onGoal) * (1 - Math.exp(-ON_GOAL_RATE * dt));
    if (seen) {
      f.toGoal = seen.yaw;
      // ぼけは画面の奥行きで決まるので、頭の向きに測った距離にする
      f.goalAt =
        1 /
        Math.max(
          30,
          seen.distance * Math.cos(Math.min(seen.angle, Math.PI / 3)),
        );
    }
    const gaze = eyeYaw(
      headYaw,
      wantYaw + wrapAngle(f.toGoal - wantYaw) * f.onGoal,
      gazeAngle,
    );
    const peer =
      Math.abs(z - NEAR_SILL_Z) < 150
        ? 1
        : input.toSill !== null
          ? 1 -
            (1 - PEER_AT) *
              smoothstep(PEER_IN_CM[1], PEER_IN_CM[0], input.toSill)
          : 0;
    const wall = 1 / Math.max(30, wallDistance(x, z, gaze, false));
    const door = doorAhead(x, z, gaze);
    // 視線が出入り口の縁を越えると、当たる所までの距離が跳ぶ。向こうの部屋は、少しずつ鮮明になる
    const slow = 1 - Math.exp(-BEYOND_RATE * dt);
    f.beyond = approach(
      f.beyond,
      door.weight > 0 ? 1 / Math.max(30, door.distance) : wall,
      slow,
    );
    f.door += (door.weight - f.door) * slow;
    const { beyond } = f;
    // 出入り口の向こうへ目を移している割合。通り過ぎるだけの出入り口は、画面に絵が無いときだけ見る
    const { nearest } = noticed(sights, x, z, gaze, headYaw, roomTurned, wall);
    const alone = smoothstep(gazeAngle, 1.5 * gazeAngle, nearest);
    const share = f.door * (peer > 0 ? peer : alone);
    // 壁から向こうの部屋へ目を移す間は、どちらも鮮明にしておく（間の何も無い所にだけ合い、画面のどこも
    // 鮮明でない瞬間を作らない）
    const both = Math.min(1, 6 * share * (1 - share));
    const passing = wall + (beyond - wall) * share;
    // 行く先の作品を見ている間は、視線がその手前の壁に当たっていても、作品に合わせる
    const toDoor = passing + (f.goalAt - passing) * f.onGoal;
    const sides = [wall, beyond].map(
      (d) => toDoor + (d - passing) * both * (1 - f.onGoal),
    );
    // 当たっている所と、近くにある絵のどれもが鮮明になる所に合わせる
    const found = noticed(sights, x, z, gaze, headYaw, roomTurned, toDoor);
    const k = 1 - Math.exp(-PICTURE_RATE * dt);
    f.near += (Math.max(found.near, ...sides) - f.near) * k;
    f.far += (Math.min(found.far, ...sides) - f.far) * k;
    // 敷居へ向かう歩き: 視線が出入り口に近づくまでは、近くの絵を見る
    const pictures = peer > 0 ? 1 - door.weight : 1;
    f.pictures +=
      (pictures - f.pictures) *
      (pictures > f.pictures ? 1 - Math.exp(-BACK_RATE * dt) : slow);
    f.clear +=
      (CLEAR_ANGLE + (found.clear - CLEAR_ANGLE) * f.pictures - f.clear) *
      (1 - Math.exp(-CLEAR_RATE * dt));
    const middle = 2 / (1 / f.near + 1 / f.far);
    f.focus = approach(
      f.focus,
      toDoor + (middle - toDoor) * f.pictures,
      1 - Math.exp(-FOCUS_RATE * dt),
    );
    out.sharp[0] = 1 / (sides[0] + (f.near - sides[0]) * f.pictures);
    out.sharp[1] = 1 / (sides[1] + (f.far - sides[1]) * f.pictures);
    const backdrop = backdropAhead(x, z, gaze);
    out.backdrop.distance = backdrop.distance;
    out.backdrop.weight += (backdrop.weight - out.backdrop.weight) * slow;
    // 壁と向こうの部屋の両方を鮮明にしている間は、奥行きのぼけが弱まる。その分、視線から離れた所のぼけを強める
    const deep =
      Math.min(1, 4 * peer) *
      (1 - f.pictures) *
      smoothstep(0.1, 0.6, Math.abs(Math.log(out.sharp[1] / out.sharp[0])));
    const distance = 1 / f.focus;
    out.point.set(
      x + Math.sin(gaze) * distance,
      eyeY,
      z + Math.cos(gaze) * distance,
    );
    out.clearCm = distance * Math.tan(f.clear);
    out.around =
      smoothstep(0, 1.2, input.since) *
      smoothstep(0, 260, input.left) *
      (1 + 0.4 * deep);
  };

  return { out, reset, step };
}
