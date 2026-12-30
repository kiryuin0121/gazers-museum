"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three/webgpu";
import { diag } from "@/lib/diag";
import { playFootstep } from "@/lib/footsteps";
import type { Sight } from "@/lib/tour/gaze";
import { tourRuntime, useTourStore } from "@/lib/tour/runtime";
import type { TourStop } from "@/lib/tour/stops";
import { type BodyPose, createWalker } from "@/lib/tour/walker";
import StandingViewer from "./StandingViewer";

// 展示室と隣の部屋を見て回る視点（段階 5b）。
// 止まっている間は「立つ人の視点」（StandingViewer）。次へ・戻るなどの依頼を受けると、行く先の作品まで歩く。
// 歩く動きは lib/tour/walker.ts が計算し、ここではカメラと、照明・ピント・目・足音に渡すだけ

// 立っている間のカメラの動きを、直近この秒数でならして歩き出しに引き継ぐ
const MOTION_SMOOTH_S = 0.08;
// 引き継ぐ、頭を回す速さの上限（ラジアン/秒）
const MAX_TURN_RATE = (60 * Math.PI) / 180;

const clamp = THREE.MathUtils.clamp;

export default function TourCamera({
  stops,
  sights,
  initialStop,
  distanceCm,
  head,
  pinned,
}: {
  stops: TourStop[];
  // 壁の絵の位置（ピントを合わせる）
  sights: Sight[];
  initialStop: number;
  // 最初の作品でだけ使う、批評用の初期の距離と頭の向き（?dist= ?head=）
  distanceCm: number | null;
  head: { yawDeg: number; pitchDeg: number } | null;
  pinned: boolean;
}) {
  const camera = useThree((state) => state.camera) as THREE.PerspectiveCamera;
  // 絵の前に立っているときの、縦の画角（度）
  const [standingFov] = useState(() => camera.fov);
  // stops が作り直されても、今いる作品から続ける
  const at = useRef(initialStop);
  const walker = useMemo(
    () => createWalker(stops, at.current, sights, camera.aspect),
    [stops, sights, camera],
  );
  const stopId = useTourStore((state) => state.stopId);
  const walking = useTourStore((state) => state.walking);
  const setUi = useTourStore((state) => state.set);
  const firstStop = useRef(true);

  // 立っている間のカメラの位置・向きと、その速さ
  const standing = useRef({
    known: false,
    position: new THREE.Vector3(),
    yaw: 0,
    pitch: 0,
    velocity: { x: 0, z: 0 },
    yawRate: 0,
    pitchRate: 0,
  });
  const scratch = useRef({
    dir: new THREE.Vector3(),
    right: new THREE.Vector3(),
  });

  const setFov = useCallback(
    (fov: number) => {
      if (camera.fov === fov) return;
      camera.fov = fov;
      camera.updateProjectionMatrix();
    },
    [camera],
  );

  useLayoutEffect(() => {
    const index = at.current;
    setFov(standingFov);
    tourRuntime.stopIds = stops.map((s) => s.id);
    tourRuntime.stillIds = stops.filter((s) => s.still).map((s) => s.id);
    tourRuntime.stopS = walker.path.stopS;
    tourRuntime.length = walker.path.length;
    tourRuntime.s = walker.state.s;
    tourRuntime.roomTurned = walker.roomTurned();
    tourRuntime.walking = false;
    tourRuntime.around.strength = 0;
    tourRuntime.approaching = index;
    tourRuntime.focus.set(...stops[index].frame.center);
    tourRuntime.sharp = null;
    tourRuntime.backdrop.weight = 0;
    setUi({ stopId: stops[index].id, walking: false });
  }, [stops, walker, setUi, setFov, standingFov]);

  const look = () => {
    const { dir } = scratch.current;
    camera.getWorldDirection(dir);
    return {
      yaw: Math.atan2(dir.x, dir.z),
      pitch: Math.asin(clamp(dir.y, -1, 1)),
    };
  };

  // 立っている間のカメラの動きを測る（近寄る途中や、頭を回した勢いのまま歩き出せるように）
  const watch = (dt: number) => {
    const s = standing.current;
    const { yaw, pitch } = look();
    if (s.known && dt > 0) {
      const k = 1 - Math.exp(-dt / MOTION_SMOOTH_S);
      const follow = (value: number, next: number) =>
        value + (next - value) * k;
      const turn = Math.atan2(Math.sin(yaw - s.yaw), Math.cos(yaw - s.yaw));
      s.velocity = {
        x: follow(s.velocity.x, (camera.position.x - s.position.x) / dt),
        z: follow(s.velocity.z, (camera.position.z - s.position.z) / dt),
      };
      s.yawRate = follow(s.yawRate, turn / dt);
      s.pitchRate = follow(s.pitchRate, (pitch - s.pitch) / dt);
    }
    s.known = true;
    s.position.copy(camera.position);
    s.yaw = yaw;
    s.pitch = pitch;
  };

  const bodyPose = (): BodyPose => {
    const s = standing.current;
    const { yaw, pitch } = look();
    const right = scratch.current.right.setFromMatrixColumn(camera.matrix, 0);
    return {
      position: camera.position.clone(),
      velocity: { ...s.velocity },
      yaw,
      yawRate: clamp(s.yawRate, -MAX_TURN_RATE, MAX_TURN_RATE),
      pitch,
      pitchRate: clamp(s.pitchRate, -MAX_TURN_RATE, MAX_TURN_RATE),
      roll: Math.asin(clamp(right.y / Math.cos(pitch), -1, 1)),
    };
  };

  useFrame((_, frameDelta) => {
    const dt = Math.min(frameDelta, 0.1);
    walker.setAspect(camera.aspect);

    // 次へ・戻る・作品の指定
    const { requests } = useTourStore.getState();
    if (requests.length > 0) {
      diag(`歩く依頼を処理 ${requests.join(",")}`);
      useTourStore.setState({ requests: [] });
      for (const wanted of requests) {
        if (typeof wanted === "number") walker.request(wanted, bodyPose());
        else {
          const index = stops.findIndex((s) => s.id === wanted);
          if (index >= 0) walker.goTo(index, bodyPose());
        }
      }
      if (walker.state.walking && !tourRuntime.walking) {
        tourRuntime.walking = true;
        firstStop.current = false;
        setUi({ walking: true });
      }
    }

    if (!walker.state.walking) {
      watch(dt);
      return;
    }

    const out = walker.step(dt);
    camera.position.copy(out.position);
    const { dir } = scratch.current;
    dir.set(
      Math.sin(out.yaw) * Math.cos(out.pitch),
      Math.sin(out.pitch),
      Math.cos(out.yaw) * Math.cos(out.pitch),
    );
    camera.lookAt(dir.add(camera.position));
    camera.rotateZ(out.roll);
    // 縦長の画面では、歩く間だけ画角を広げる
    setFov(standingFov + out.widen);
    if (out.footfall !== null)
      playFootstep(out.footfall, {
        x: camera.position.x,
        z: camera.position.z,
        yaw: out.yaw,
      });

    // 隣の部屋の作品の前を過ぎたら、隣の部屋と見る人を一緒に 180° 回す（見える物は変わらない。lib/nextRoom.ts）。
    // 部屋は、このフレームの描画の前に回る（NextRoom.tsx）
    tourRuntime.s = walker.state.s;
    tourRuntime.roomTurned = walker.roomTurned();
    const { focus } = walker;
    tourRuntime.focus.copy(focus.point);
    tourRuntime.sharp = out.arrived === null ? focus.sharp : null;
    tourRuntime.backdrop.distance = focus.backdrop.distance;
    tourRuntime.backdrop.weight =
      out.arrived === null ? focus.backdrop.weight : 0;
    tourRuntime.around.clearCm = focus.clearCm;
    tourRuntime.around.strength = focus.around;
    tourRuntime.approaching = out.approaching;

    if (out.arrived !== null) {
      const { id } = stops[out.arrived];
      diag(`着いた ${id}`);
      at.current = out.arrived;
      tourRuntime.walking = false;
      standing.current.known = false;
      standing.current.velocity = { x: 0, z: 0 };
      standing.current.yawRate = 0;
      standing.current.pitchRate = 0;
      setUi({ stopId: id, walking: false });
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
