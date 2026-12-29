// /api/portraits とのやりとり。応答は 1 行に 1 つの JSON で、制作が進むたびに届く

export type PortraitStage = "checking" | "painting" | "inspecting";

// minor: 18 歳以上と確かめられない / photo: 写真が使えない / likeness: 似た絵にならなかった
// limit: 回数の上限 / closed: 受け付けていない / failed: 通信や制作の失敗
export type PortraitFailure =
  | "minor"
  | "photo"
  | "likeness"
  | "limit"
  | "closed"
  | "failed";

export type PortraitMessage =
  | { type: "stage"; stage: PortraitStage }
  // 描き替えた頭部の切り出し（PNG、base64）
  | { type: "painted"; image: string }
  | { type: "rejected"; reason: PortraitFailure };

// 1 回に送れる写真（正面と、あれば左右）と、1 枚の大きさの上限
export const MAX_PHOTOS = 3;
export const MAX_PHOTO_BYTES = 1_500_000;
