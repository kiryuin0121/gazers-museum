// 目が動く絵の、まぶたの線の表と動く量を書き出す。共通の処理を変える前と後で比べ、同じであることを確かめるのに使う
// 使い方: bun tools/review/lid-profile-dump.ts > 前.txt（変えた後にもう一度書き出して diff で比べる）
import { createHash } from "node:crypto";
import { createLidProfileTexture, eyeXRange, maxLidDrop } from "@/lib/eyeLids";
import { paintings } from "@/lib/paintings";

for (const painting of paintings) {
  const data = createLidProfileTexture(painting).image.data as Float32Array;
  const hash = createHash("sha256")
    .update(new Uint8Array(data.buffer))
    .digest("hex");
  console.log(painting.id, hash);
  for (const eye of painting.eyes)
    console.log(
      eye.side,
      eyeXRange(eye),
      maxLidDrop(eye, painting.eyeRegion.width),
    );
}
