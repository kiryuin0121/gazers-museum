// 手元のスクリプト用: 画像ファイルと lib/portrait/raster.ts の画素の行き来
import sharp from "sharp";
import {
  fromRgba8,
  type Plane,
  plane,
  type Raster,
  toRgba8,
} from "@/lib/portrait/raster";

export async function readImage(
  file: string,
  size?: { width: number; height: number },
): Promise<Raster> {
  let image = sharp(file);
  if (size)
    image = image.resize(size.width, size.height, {
      fit: "fill",
      kernel: "lanczos3",
    });
  const { data, info } = await image
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return fromRgba8(data, info.width, info.height);
}

export async function readMask(
  file: string,
  size: { width: number; height: number },
): Promise<Plane> {
  const image = await readImage(file, size);
  const out = plane(size.width, size.height);
  for (let i = 0; i < out.data.length; i++) out.data[i] = image.data[i * 3];
  return out;
}

const encoder = (image: Raster) =>
  sharp(Buffer.from(toRgba8(image).buffer), {
    raw: { width: image.width, height: image.height, channels: 4 },
  });
export const writePng = (image: Raster, file: string) =>
  encoder(image).png().toFile(file);
export const writeWebp = (image: Raster, file: string, quality: number) =>
  encoder(image).removeAlpha().webp({ quality }).toFile(file);
