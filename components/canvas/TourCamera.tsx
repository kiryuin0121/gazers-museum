"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import { diag } from "@/lib/diag";
import { playFootstep } from "@/lib/footsteps";
import { FLOOR_Y, VIEWER_EYE_HEIGHT_CM } from "@/lib/galleryRoom";
import { buildDeparture, type Departure } from "@/lib/tour/departure";
import {
  advanceGait,
  footfallForce,
  gaitPose,
  heelLanded,
} from "@/lib/tour/gait";
import { advanceHead, bank, eyeShift, turnSteps } from "@/lib/tour/head";
import { createTourLook } from "@/lib/tour/look";
import { mod, smoothstep, springStep, wrapAngle } from "@/lib/tour/motion";
import { buildTourPath, turnPoint } from "@/lib/tour/path";
import { tourRuntime, useTourStore } from "@/lib/tour/runtime";
import type { TourStop } from "@/lib/tour/stops";
import StandingViewer from "./StandingViewer";

// 展示室と隣の部屋を見て回る視点（段階 5b）。
// 止まっている間は「立つ人の視点」（StandingViewer）。次へ・戻るで、壁に沿った道筋を歩いて次の作品へ向かう。
// - 加速・減速のある歩き。止まる位置にぴったり止まる
// - 視線が体より先に次の作品へ向く（壁に沿った「見る点」を体より先に進める）。通り過ぎる絵に目をやりながら歩く
// - 毎回の揺らぎ（道筋の横のずれ、速さ、視線の先行）と、気づかない程度の揺れ
// - 敷居をまたいで隣の部屋へ入り、奥の敷居をまたいで展示室へ戻る。計算は、途中で回らない一続きの座標
//   （lib/tour/path.ts）で行い、カメラに置く所で部屋の座標に直す
// - 移動中にもう一度「次へ」で止まらずその先へ。逆向きなら、その場で振り返って戻る

// 歩く速さ（cm/s）と、加速・減速の強さ（cm/s²）
const WALK_SPEED = 80;
const ACCEL = 45;
// 止まるとき: 最後の 2〜3 歩で体重を受け止め、速さがなめらかに 0 になる（平均の減速、cm/s²）
const DECEL = 28;
// 加速の変わり方をならす（1 秒あたり。急に踏み出さない）
const ACCEL_SMOOTH = 5;
// 毎回の揺らぎ: 速さ ±8%、道筋の横のずれ ±25cm、視線の先行 ±15%
const SPEED_JITTER = 0.08;
const LATERAL_CM = 25;
const LEAD_JITTER = 0.15;
// 見る点を、体の位置より先に進める長さ（壁に沿った周長の cm）。歩く速さに合わせて伸ばす
// （止まっている所から急に先を見ない。歩き出してから、次の作品の方へ目が先に向いていく）
const LOOK_LEAD_CM = 150;
const LOOK_LEAD_AT_REST = 0.25;
// 歩いている間、進む向きを視線に混ぜる割合（最大）
// （0.3 だと、壁を見たまま 65° ずれた向きへ普段の速さで進み、横歩きに見えた。2026-12-29）
const HEADING_MIX = 0.5;
// 頭を上下に向ける速さ（臨界減衰のばね、1 秒あたり）。左右は lib/tour/head.ts
const PITCH_OMEGA = 3.2;
// 歩き出すとき、立っていた所（頭を回した・寄った・下がった所）から道筋へ合流するまでの距離（道筋の上の cm）。
// 時間で溶かすと、下がった位置から歩き出したとき、最初に絵へまっすぐ寄る動きになった（2026-12-10 のユーザーの指摘）。
// 距離で合流すると、立っていた所から斜めに次の作品へ向かう道筋になる。道筋から離れているほど長い距離で合流する。
// 合流は、立っていた所から道筋の先の点への曲線を一定の速さで歩く（lib/tour/departure.ts）。
// 途中で逆向きに戻るときだけ、残ったずれを歩いた距離で溶かす
const DEPART_BLEND_MIN_CM = 160;
const DEPART_BLEND_PER_OFFSET = 3;
// 合流する所は、次の作品までの残りのこの割合より手前
const DEPART_JOIN_MAX_FRACTION = 0.6;
// 合流する所での、向かってきた向きと道筋の向きの差の上限（度）
const JOIN_ANGLE_DEG = 40;
// 歩き出し: 先に頭と体を行く先へ向け、それから歩き出す。体重を前へ移して速さを上げ始める時刻と、普通に踏み出せる時刻（秒）。
// 向きを変えながら同時に進むと、横へ滑る動きになり、歩いていないのに足音がするように聞こえた（2026-12-28）
const SET_OFF_S: [number, number] = [0.35, 1.5];
// 歩き出す前に、見る点を先へ送り終える時刻（秒）と、送るのを歩く速さに任せ始める・任せきる時刻（秒）
const TURN_LOOK_S = 1.2;
const TURN_RELEASE_S: [number, number] = [1.8, 3.6];
// 歩き出しの歩の進み: 両足で立った所から踏み出し、最初のかかとが着くまで
const FIRST_STEP_PHASE = 0.4;
// 敷居へ向かうときと、引き返すとき（2026-12-29）: 足を踏み替えて体を回しながら、もう歩き出している。
// 歩く速さは、頭の向きと進む向きのずれで決める（横や後ろへの 1 歩は小さく、向きが合うにつれて普段の歩幅になる）
// 体重を移し始める時刻と、踏み出せる時刻（秒）
const TURN_SET_OFF_S: [number, number] = [0.15, 1.1];
// 普段の速さで歩けるずれと、横や後ろへの小さな歩でしか進めないずれ（度）、そのときの速さの割合
const TURN_ALIGNED_DEG: [number, number] = [25, 78];
const TURN_STEP_PACE = 0.3;
// その場で踏み替えるときの体の揺れを、歩く速さに直した値（cm/s。1 秒に 1.5 歩踏み替えるとき）
const TURN_SWAY_SPEED = 48;
const TURN_SWAY_STEPS = 1.5;
// 回る間、行く先の床へ目を落とす角度（度。一番速く回るとき）
const TURN_GLANCE_DEG = 2;
// 目の位置の基準を、立ち止まる向きへ移し始める残りの距離（cm）と、移す速さ（1 秒あたり）
const EYE_REF_WITHIN_CM = 220;
const EYE_REF_RATE = 2.5;
// 曲がりを見る先の距離、普段の速さで回れる半径、止まる作品の手前で見るのをやめる距離（cm）
const BEND_AHEAD_CM = 24;
const BEND_RADIUS_CM = 130;
const BEND_FROM_TARGET_CM = 200;
// 敷居をまたぐ区間で、ピントの点を移す速さ（1 秒あたり）
const FOCUS_RATE = 2.5;
// 敷居の手前では、道筋からのずれを無くして真ん中をまたぐ: 合流し終える、敷居までの距離（cm）と、
// 横のずれを無くし終える・始める、敷居からの距離（cm）
const JOIN_BEFORE_SILL_CM = 50;
const SILL_LATERAL_CM: [number, number] = [70, 250];
// 目が動き出す、次の作品までの残りの距離（cm）
const AWAKE_WITHIN_CM = 300;

export default function TourCamera({
  stops,
  initialStop,
  distanceCm,
  head,
  pinned,
}: {
  stops: TourStop[];
  initialStop: number;
  // 最初の作品でだけ使う、批評用の初期の距離と頭の向き（?dist= ?head=）
  distanceCm: number | null;
  head: { yawDeg: number; pitchDeg: number } | null;
  pinned: boolean;
}) {
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  const eyeY = FLOOR_Y + VIEWER_EYE_HEIGHT_CM;
  const path = useMemo(() => buildTourPath(stops), [stops]);
  const lookAt = useMemo(() => createTourLook(stops, path), [stops, path]);
  const stopId = useTourStore((state) => state.stopId);
  const walking = useTourStore((state) => state.walking);
  const setUi = useTourStore((state) => state.set);
  const firstStop = useRef(true);

  const walk = useRef({
    s: 0,
    v: 0,
    a: 0,
    target: 0,
    speed: WALK_SPEED,
    lead: LOOK_LEAD_CM,
    // 作品と作品の間ごとの、道筋の横のずれ（cm）
    lateral: stops.map(() => 0),
    // 頭の向き（y 軸まわりと上下、ラジアン）とその速さ
    yaw: 0,
    pitch: 0,
    yawV: 0,
    yawA: 0,
    pitchV: 0,
    // 目の位置の弧（lib/tour/head.ts）の基準にする頭の向き（床の上のベクトル）。立ち止まる向きへ移していく
    eyeRef: { x: 0, z: 0 },
    // 体の位置（揺れと、頭を回した分を含まない）
    base: new THREE.Vector3(),
    // 歩き出したときの、道筋からのずれ
    departOffset: new THREE.Vector3(),
    departS: 0,
    // 立ち止まった所から歩き出した位置（弧長）
    from: 0,
    departSpan: DEPART_BLEND_MIN_CM,
    // ピントを合わせている点
    focus: new THREE.Vector3(),
    // 部屋全体を見渡している割合（tourRuntime.overview）
    overview: 0,
    // 向きが合うまで、歩く速さを抑えている間 true。ずれは、頭の向きと進む向きの差（ラジアン）
    aligning: false,
    // 前のフレームにいた区間（後ろの作品の番号）
    leg: -1,
    misaligned: Math.PI,
    // 最後に歩いた向き（s が増える向きが 1）
    heading: 1,
    // 止まっていた所から道筋へ合流する曲線（合流したら null）
    departure: null as Departure | null,
    // 歩き出したときの、目の高さからのずれ（近寄る途中の頭の上下。合流するまでに戻す）
    departY: 0,
    // 止まり始めてから: 始めの速さ、残りの距離（弧長）、かける時間、経った時間（秒）。歩いている間は null
    brake: null as { v: number; distance: number; s: number; t: number } | null,
    // 今のフレームで、ずれを残している割合
    blend: 0,
    time: 0,
    // 歩数（lib/tour/gait.ts）と、立ち止まった所から歩き出した時刻
    phase: 0,
    setOffAt: Number.NEGATIVE_INFINITY,
  });

  useLayoutEffect(() => {
    tourRuntime.stopS = path.stopS;
    tourRuntime.length = path.length;
    tourRuntime.stopIds = stops.map((s) => s.id);
    tourRuntime.stillIds = stops.filter((s) => s.still).map((s) => s.id);
    tourRuntime.s = path.stopS[initialStop];
    tourRuntime.roomTurned = path.roomTurnedAt(tourRuntime.s);
    tourRuntime.walking = false;
    tourRuntime.approaching = initialStop;
    tourRuntime.focus.set(...stops[initialStop].frame.center);
    walk.current.s = path.stopS[initialStop];
    walk.current.target = walk.current.s;
    setUi({ stopId: stops[initialStop].id, walking: false });
  }, [path, stops, initialStop, setUi]);

  // 弧長 s から見て、向き direction にある次の作品の位置（一周を超える分も含めた弧長）と、その作品の番号
  const nextStop = (s: number, direction: 1 | -1) => {
    const { stopS, length } = path;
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
  const stopIndexAt = (s: number) => {
    const { stopS, length } = path;
    const q = mod(s - stopS[0], length) + stopS[0];
    return stopS.findIndex((x) => Math.abs(x - q) < 1);
  };

  const scratch = useRef({
    point: new THREE.Vector3(),
    tangent: new THREE.Vector3(),
    look: new THREE.Vector3(),
    dir: new THREE.Vector3(),
    body: new THREE.Vector3(),
    focusGoal: new THREE.Vector3(),
  });

  // 今のカメラの位置を、一続きの座標で
  const bodyPosition = () => {
    const { body } = scratch.current;
    body.copy(camera.position);
    return path.turnedAt(walk.current.s) ? turnPoint(body) : body;
  };

  // 次の作品までの間に、敷居があるか
  const sillAhead = (s: number, direction: 1 | -1) =>
    path.toSill(s, direction) < Math.abs(nextStop(s, direction).s - s);

  const depart = (target: number) => {
    const w = walk.current;
    const from = stopIndexAt(w.s);
    const turningBack =
      tourRuntime.walking && Math.sign(target - w.s) !== w.heading;
    // 止まっていた所から歩き出すときだけ、揺らぎを選び直す
    if (!tourRuntime.walking && from >= 0) {
      const jitter = () => Math.random() * 2 - 1;
      w.speed = WALK_SPEED * (1 + jitter() * SPEED_JITTER);
      w.lead = LOOK_LEAD_CM * (1 + jitter() * LEAD_JITTER);
      const leg =
        target > w.s ? from : (from - 1 + stops.length) % stops.length;
      w.lateral[leg] = jitter() * LATERAL_CM;
      // 今の頭の向きと、道筋からのずれから始める
      const forward = camera.getWorldDirection(scratch.current.dir);
      const body = bodyPosition();
      w.yaw = wrapAngle(
        Math.atan2(forward.x, forward.z) + (path.turnedAt(w.s) ? Math.PI : 0),
      );
      w.pitch = Math.asin(THREE.MathUtils.clamp(forward.y, -1, 1));
      w.yawV = 0;
      w.yawA = 0;
      w.eyeRef = { x: Math.sin(w.yaw), z: Math.cos(w.yaw) };
      w.pitchV = 0;
      // 立った姿勢から 1 歩目を踏み出す（踏み出す足は、前に止まったときの続き）
      w.phase = Math.ceil(w.phase) + FIRST_STEP_PHASE;
      w.setOffAt = w.time;
      w.from = w.s;
      w.focus.copy(tourRuntime.focus);
      if (path.turnedAt(w.s)) turnPoint(w.focus);
      path.pointAt(w.s, scratch.current.point);
      const away = Math.hypot(
        body.x - scratch.current.point.x,
        body.z - scratch.current.point.z,
      );
      const sign = Math.sign(target - w.s);
      const longest = Math.min(
        Math.abs(target - w.s) * DEPART_JOIN_MAX_FRACTION,
        path.toSill(w.s, sign) - JOIN_BEFORE_SILL_CM,
      );
      let span = Math.min(
        Math.max(DEPART_BLEND_MIN_CM, away * DEPART_BLEND_PER_OFFSET),
        longest,
      );
      // 道筋が回り込んでいる間は合流しない（立っていた所から見て、道筋の向きが行く先へそろう所まで先へ）
      const { point, tangent } = scratch.current;
      while (span < longest) {
        path.pointAt(w.s + sign * span, point);
        path.tangentAt(w.s + sign * span, tangent);
        const heading = Math.atan2(tangent.x * sign, tangent.z * sign);
        const toward = Math.atan2(point.x - body.x, point.z - body.z);
        if (
          Math.abs(wrapAngle(heading - toward)) <
          THREE.MathUtils.degToRad(JOIN_ANGLE_DEG)
        )
          break;
        span = Math.min(longest, span + 10);
      }
      w.departure = buildDeparture(
        path,
        new THREE.Vector3(body.x, 0, body.z),
        w.s,
        w.s + Math.sign(target - w.s) * span,
      );
      w.departOffset.set(0, 0, 0);
      w.departS = w.s;
      w.departSpan = 1;
      w.departY = camera.position.y - eyeY;
    } else if (
      w.departure &&
      Math.sign(target - w.s) !== Math.sign(w.departure.sJ - w.departure.s0)
    ) {
      // 合流の途中で逆向きに戻る: 今の位置の道筋からのずれを、歩いた距離で溶かす
      const dep = w.departure;
      w.departY *= 1 - smoothstep(0, 1, (w.s - dep.s0) / (dep.sJ - dep.s0));
      path.pointAt(w.s, scratch.current.point);
      const body = w.base;
      w.departOffset.set(
        body.x - scratch.current.point.x,
        0,
        body.z - scratch.current.point.z,
      );
      w.departure = null;
      w.departS = w.s;
      w.departSpan = Math.max(
        DEPART_BLEND_MIN_CM,
        w.departOffset.length() * DEPART_BLEND_PER_OFFSET,
      );
    } else if (!w.departure) {
      // 歩いている途中で目標が変わった: 残っているずれを、今の位置から溶かし直す
      w.departOffset.multiplyScalar(w.blend);
      w.departY *= w.blend;
      w.departS = w.s;
    }
    // 敷居へ向かうときと引き返すときは、向きが合うまで小さな歩で体を回す
    if (!tourRuntime.walking || turningBack) {
      w.aligning = turningBack || sillAhead(w.s, target > w.s ? 1 : -1);
      w.misaligned = Math.PI;
    }
    // 着くまでに溶かしきる（着いたら立つ人の視点の初期の位置にちょうど一致させる）
    w.departSpan = Math.max(1, Math.min(w.departSpan, Math.abs(target - w.s)));
    w.target = target;
    w.brake = null;
    tourRuntime.walking = true;
    setUi({ walking: true });
  };

  useFrame((_, frameDelta) => {
    const dt = Math.min(frameDelta, 0.1);
    const w = walk.current;
    w.time += dt;

    // 次へ・戻るの依頼
    const { requests } = useTourStore.getState();
    if (requests.length > 0) {
      diag(`次へ・戻るの要求を処理 ${requests.join(",")}`);
      useTourStore.setState({ requests: [] });
      for (const direction of requests) {
        const moving = tourRuntime.walking ? Math.sign(w.target - w.s) : 0;
        if (moving === 0 || moving === direction) {
          // 止まっているなら次の作品へ。同じ向きに歩いているなら、目標をさらに先の作品へ
          const from = moving === 0 ? w.s : w.target;
          depart(nextStop(from, direction as 1 | -1).s);
        } else {
          // 逆向き: いま歩いている区間の、後ろの作品へ戻る
          depart(nextStop(w.s, direction as 1 | -1).s);
        }
      }
    }

    if (!tourRuntime.walking) {
      tourRuntime.s = w.s;
      tourRuntime.roomTurned = path.roomTurnedAt(w.s);
      return;
    }

    // 歩く: 残りの距離が、なめらかに止まるのに要る距離になったら止まり始める
    const remaining = w.target - w.s;
    const direction = Math.sign(remaining);
    const sinceSetOff = w.time - w.setOffAt;
    // 合流の曲線の上は、曲線の長さで一定の速さに歩く（道筋の弧長の進みに直す）
    const dep = w.departure;
    const joinScale = dep ? Math.abs(dep.sJ - dep.s0) / dep.length : 1;
    if (
      !w.brake &&
      !dep &&
      w.v * direction > 0 &&
      Math.abs(remaining) <= (w.v * w.v) / (2 * DECEL)
    )
      w.brake = {
        v: w.v,
        distance: remaining,
        // 速さを smoothstep の形で 0 にすると、進む距離は「始めの速さ × 時間 ÷ 2」
        s: (2 * remaining) / w.v,
        t: 0,
      };
    const deg = THREE.MathUtils.radToDeg(w.misaligned);
    const alignedPace = w.aligning
      ? 1 - (1 - TURN_STEP_PACE) * smoothstep(...TURN_ALIGNED_DEG, deg)
      : 1;
    // 止まらずに作品の前を通り抜けるとき: 小さく回り込む所では速さを落とす（人の歩く速さは、曲がりの半径の 1/3 乗に従う）
    let bend = 1;
    if (!dep && Math.abs(remaining) > BEND_FROM_TARGET_CM) {
      const at = w.s + direction * BEND_AHEAD_CM;
      const { point: before, tangent: after } = scratch.current;
      path.tangentAt(at - BEND_AHEAD_CM / 2, before);
      path.tangentAt(at + BEND_AHEAD_CM / 2, after);
      const radius = BEND_AHEAD_CM / Math.max(before.angleTo(after), 1e-3);
      bend = Math.min(1, Math.cbrt(radius / BEND_RADIUS_CM));
    }
    if (w.brake) {
      const b = w.brake;
      b.t += dt;
      const u = Math.min(1, b.t / b.s);
      w.v = b.v * (1 - smoothstep(0, 1, u));
      w.a = (-6 * u * (1 - u) * b.v) / b.s;
      w.s = w.target - b.distance * (1 - 2 * (u - u ** 3 + u ** 4 / 2));
      if (u >= 1) w.s = w.target;
    } else {
      const desired =
        direction *
        w.speed *
        smoothstep(...(w.aligning ? TURN_SET_OFF_S : SET_OFF_S), sinceSetOff) *
        alignedPace *
        bend;
      const command = THREE.MathUtils.clamp((desired - w.v) * 4, -ACCEL, ACCEL);
      w.a += (command - w.a) * (1 - Math.exp(-ACCEL_SMOOTH * dt));
      w.v += w.a * dt;
      w.s += w.v * dt * joinScale;
    }
    // 行き過ぎたら、ちょうど止まる
    if (Math.sign(w.target - w.s) !== direction) {
      w.s = w.target;
      w.v = 0;
      w.a = 0;
    }
    tourRuntime.s = w.s;
    // 隣の部屋の作品の前を過ぎたら、隣の部屋と見る人を一緒に 180° 回す（見える物は変わらない。lib/nextRoom.ts）
    tourRuntime.roomTurned = path.roomTurnedAt(w.s);
    const turned = path.turnedAt(w.s);

    // 体の位置: 道筋 ＋ 区間ごとの横のずれ（両端で 0）＋ 歩き出しのずれ（溶かす）
    const { point, tangent, look, dir, focusGoal } = scratch.current;
    path.pointAt(w.s, point);
    path.tangentAt(w.s, tangent);
    const { stopS, length } = path;
    const local = mod(w.s - stopS[0], length) + stopS[0];
    let leg = stops.length - 1;
    for (let i = 0; i < stops.length; i++) if (stopS[i] <= local) leg = i;
    const legEnd = leg + 1 < stops.length ? stopS[leg + 1] : stopS[0] + length;
    const legFrac = (local - stopS[leg]) / (legEnd - stopS[leg]);
    const lateral =
      w.lateral[leg] *
      Math.sin(Math.PI * legFrac) *
      smoothstep(
        ...SILL_LATERAL_CM,
        Math.min(path.toSill(w.s, 1), path.toSill(w.s, -1)),
      );
    // 合流の曲線の上: 曲線の点と向き（横のずれは作品の所で 0 なので、歩き出した所はちょうど立っていた所）
    // 目の高さのずれを戻す割合（合流の曲線の上は曲線の進みで、それ以外は道筋からのずれと同じ割合で）
    let keepY = 0;
    if (dep) {
      const u = (w.s - dep.s0) / (dep.sJ - dep.s0);
      keepY = 1 - smoothstep(0, 1, u);
      if (u >= 1 || u < 0) w.departure = null;
      else dep.at(w.s, point, tangent);
    }
    w.base.copy(point);
    point.x += tangent.z * lateral;
    point.z -= tangent.x * lateral;
    const blend = 1 - smoothstep(0, w.departSpan, Math.abs(w.s - w.departS));
    w.blend = blend;
    if (!dep) keepY = blend;
    point.addScaledVector(w.departOffset, blend);
    w.base.addScaledVector(w.departOffset, blend);

    // 体の動き: 立ち足の上を重心が越えていく（lib/tour/gait.ts）。足音も同じ歩から鳴らす
    const speed = Math.abs(w.v);
    const pace = Math.min(1, speed / WALK_SPEED);
    const phaseBefore = w.phase;
    // その場で回っている間も足は踏み替える。歩いているなら、歩の中で回る
    const pivot = turnSteps(w.yawV);
    w.phase = Math.max(advanceGait(w.phase, speed, dt), w.phase + pivot * dt);
    const gait = gaitPose(
      w.phase,
      Math.max(
        speed,
        TURN_SWAY_SPEED * smoothstep(0, 1, pivot / TURN_SWAY_STEPS),
      ),
    );
    // 進む向き（逆に回るときは道筋の向きの反対）
    const heading = Math.sign(w.v) || direction;
    const fx = tangent.x * heading;
    const fz = tangent.z * heading;
    const { body } = scratch.current;
    body.set(
      point.x + fx * gait.forward - fz * gait.right,
      eyeY + gait.up + w.departY * keepY,
      point.z + fz * gait.forward + fx * gait.right,
    );
    // 頭を回した分だけ、目の位置が首の軸のまわりを動く。立ち止まるまでに、その作品の正面の位置に合わせる
    if (Math.abs(remaining) < EYE_REF_WITHIN_CM) {
      const facing =
        stops[stopIndexAt(w.target)].frame.yaw +
        (path.turnedAt(w.target) ? 0 : Math.PI);
      const k = 1 - Math.exp(-EYE_REF_RATE * dt);
      w.eyeRef.x += (Math.sin(facing) - w.eyeRef.x) * k;
      w.eyeRef.z += (Math.cos(facing) - w.eyeRef.z) * k;
    }
    const [eyeX, eyeZ] = eyeShift(w.eyeRef, w.yaw);
    body.x += eyeX;
    body.z += eyeZ;
    camera.position.copy(body);
    if (turned) turnPoint(camera.position);
    const turnYaw = turned ? Math.PI : 0;
    if (heelLanded(phaseBefore, w.phase))
      playFootstep(footfallForce(speed, w.yawV), {
        x: camera.position.x,
        z: camera.position.z,
        yaw: w.yaw + turnYaw,
      });

    // 見る点: 体より先に進める（目標の作品の先へは行かない。lib/tour/look.ts）
    const turning =
      smoothstep(0, TURN_LOOK_S, sinceSetOff) *
      (1 - smoothstep(TURN_RELEASE_S[0], TURN_RELEASE_S[1], sinceSetOff));
    const lead =
      w.lead *
      (LOOK_LEAD_AT_REST + (1 - LOOK_LEAD_AT_REST) * Math.max(pace, turning));
    // 着いて頭の向きが落ち着くのを待つ間は、歩いてきた向きのまま
    if (direction !== 0) w.heading = direction;
    const overview = lookAt(
      { s: w.s, target: w.target, direction: w.heading, lead, from: w.from },
      look,
      focusGoal,
    );
    // 止まらずに作品の前を通り抜けて、敷居へ向かう区間に入った: 立ち止まった所からと同じように振り返る
    if (
      leg !== w.leg &&
      direction !== 0 &&
      sillAhead(w.s, direction > 0 ? 1 : -1)
    )
      w.aligning = true;
    w.leg = leg;
    // 敷居をまたぐ区間と隣の部屋の中では、頭が向き直るのに合わせてピントを移す（まだ画面にある絵を先にぼかさない）
    const follow = 1 - Math.exp(-FOCUS_RATE * dt);
    w.focus.lerp(focusGoal, overview !== null ? follow : 1);
    w.overview += ((overview ?? 0) - w.overview) * follow;
    tourRuntime.overview = w.overview;
    tourRuntime.focus.copy(w.focus);
    if (turned) turnPoint(tourRuntime.focus);
    dir.copy(look).sub(body).normalize();
    // 歩いている間は、進む向きも少し混ぜる
    const headingMix =
      HEADING_MIX *
      // 歩き出しでは、速さが上がるのを待たずに行く先へ向く
      Math.max(pace, turning) *
      smoothstep(0, 200, Math.abs(w.target - w.s));
    if (headingMix > 0 && Math.abs(w.v) > 1) {
      // 引き返し始めは体がまだ前へ流れているので、これから行く向きを使う
      const sign = w.aligning ? direction : Math.sign(w.v);
      dir.x += (tangent.x * sign - dir.x) * headingMix;
      dir.z += (tangent.z * sign - dir.z) * headingMix;
      dir.y *= 1 - headingMix;
      dir.normalize();
    }
    const wantYaw = Math.atan2(dir.x, dir.z);
    let wantPitch = Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1));
    wantPitch -=
      THREE.MathUtils.degToRad(TURN_GLANCE_DEG) *
      smoothstep(0, 1, pivot / TURN_SWAY_STEPS);
    const head = { yaw: w.yaw, rate: w.yawV, accel: w.yawA };
    advanceHead(head, wantYaw, w.phase, dt);
    w.yaw = head.yaw;
    w.yawV = head.rate;
    w.yawA = head.accel;
    w.misaligned = Math.abs(
      wrapAngle(
        w.yaw - Math.atan2(tangent.x * direction, tangent.z * direction),
      ),
    );
    if (w.misaligned < THREE.MathUtils.degToRad(TURN_ALIGNED_DEG[0]))
      w.aligning = false;
    const pitchNext = springStep(w.pitch, w.pitchV, wantPitch, PITCH_OMEGA, dt);
    w.pitch = pitchNext.x;
    w.pitchV = pitchNext.v;
    look.set(
      Math.sin(w.yaw + turnYaw) * Math.cos(w.pitch),
      Math.sin(w.pitch),
      Math.cos(w.yaw + turnYaw) * Math.cos(w.pitch),
    );
    camera.lookAt(look.add(camera.position));
    camera.rotateZ(THREE.MathUtils.degToRad(gait.roll) + bank(speed, w.yawV));

    // 次に着く作品と、目が動き出すか
    const ahead2 = nextStop(w.s - direction * 0.6, (direction || 1) as 1 | -1);
    tourRuntime.approaching =
      Math.abs(ahead2.s - w.s) < AWAKE_WITHIN_CM ? ahead2.index : -1;

    // 着いた: 止まって、頭の向きが落ち着いたら、立つ人の視点に渡す
    const settled =
      w.s === w.target &&
      Math.abs(wrapAngle(wantYaw - w.yaw)) < 0.003 &&
      Math.abs(wantPitch - w.pitch) < 0.003 &&
      Math.abs(w.yawV) + Math.abs(w.pitchV) < 0.01;
    if (settled) {
      const index = stopIndexAt(w.s);
      diag(`着いた ${stops[index].id}`);
      tourRuntime.walking = false;
      w.overview = 0;
      tourRuntime.overview = 0;
      w.aligning = false;
      tourRuntime.approaching = index;
      tourRuntime.focus.set(...stops[index].frame.center);
      firstStop.current = false;
      setUi({ stopId: stops[index].id, walking: false });
    }
  });

  const current = stops.find((s) => s.id === stopId);
  if (walking || !current) return null;
  const useInitial = firstStop.current;
  return (
    <StandingViewer
      key={current.id}
      view={current.frame}
      distanceCm={(useInitial ? distanceCm : null) ?? current.viewingDistance}
      head={useInitial ? head : null}
      pinned={useInitial && pinned}
      // 批評用に距離・向きを固定したときは近寄らない
      approachCm={useInitial && pinned ? null : current.closeDistance}
    />
  );
}
