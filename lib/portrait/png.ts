import { type Raster, toRgba8 } from "./raster";

// 画素をそのまま PNG にする。目の層の色は不透明度と別々に使うので、canvas（色に不透明度が掛かり、
// 透明に近い所の色が失われる）を通さずに書き出す
const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function chunk(type: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++)
    crc = CRC[(crc ^ out[i]) & 0xff] ^ (crc >>> 8);
  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return out;
}

export async function encodePng(image: Raster): Promise<Blob> {
  const { width, height } = image;
  const pixels = toRgba8(image);
  const bytes = image.channels === 4 ? 4 : 3;
  const stride = width * bytes;
  const lines = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1);
    // 左の画素との差で持つ（なめらかな絵がよく縮む）
    lines[o] = 1;
    for (let x = 0; x < width; x++)
      for (let c = 0; c < bytes; c++) {
        const i = (y * width + x) * 4 + c;
        lines[o + 1 + x * bytes + c] = pixels[i] - (x > 0 ? pixels[i - 4] : 0);
      }
  }
  const packed = new Uint8Array(
    await new Response(
      new Blob([lines]).stream().pipeThrough(new CompressionStream("deflate")),
    ).arrayBuffer(),
  );
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 8;
  header[9] = bytes === 4 ? 6 : 2;
  return new Blob(
    [
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", packed),
      chunk("IEND", new Uint8Array()),
    ],
    { type: "image/png" },
  );
}
