"use client";

import { useThree } from "@react-three/fiber";
import type { ReactNode } from "react";
import { preloadDecodedTexture, useLoadedTextures } from "@/lib/decodedTexture";
import { useModel } from "@/lib/loadRetry";

// 展示室が出る前に要る素材を、まとめて同時に読み、全部そろってから部屋を作る（2026-12-29）。
// 部屋の中の部品がそれぞれ素材を待つと、待つたびに部屋の全体が作り直され、読み込みも 1 組ずつ順番になる。
// images は、使う側の useDecodedTexture と同じ組で渡す（組が違うと別の物として読まれる）。
// ここに無い素材は、これまで通り使う部品が自分で待つ
export default function InitialAssets({
  images,
  models,
  children,
}: {
  images: (string | string[])[];
  models: string[];
  children: ReactNode;
}) {
  const gl = useThree((state) => state.gl);
  for (const input of images) preloadDecodedTexture(gl, input);
  for (const url of models) useModel.preload(url);
  return (
    <AwaitImages images={images}>
      <AwaitModels models={models}>{children}</AwaitModels>
    </AwaitImages>
  );
}

// 1 組ずつ入れ子にして待つ（並べて置くと、React が待っている間に中の部屋を先に描き始める）
function AwaitImages({
  images,
  children,
}: {
  images: (string | string[])[];
  children: ReactNode;
}) {
  if (images.length === 0) return children;
  return (
    <AwaitImage input={images[0]}>
      <AwaitImages images={images.slice(1)}>{children}</AwaitImages>
    </AwaitImage>
  );
}

function AwaitImage({
  input,
  children,
}: {
  input: string | string[];
  children: ReactNode;
}) {
  useLoadedTextures(input);
  return children;
}

function AwaitModels({
  models,
  children,
}: {
  models: string[];
  children: ReactNode;
}) {
  if (models.length === 0) return children;
  return (
    <AwaitModel url={models[0]}>
      <AwaitModels models={models.slice(1)}>{children}</AwaitModels>
    </AwaitModel>
  );
}

function AwaitModel({ url, children }: { url: string; children: ReactNode }) {
  useModel(url);
  return children;
}
