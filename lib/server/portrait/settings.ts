// 肖像画の制作の設定。環境変数で上書きできる（services/portrait/README.md の「設定」）
export type PortraitSettings = {
  imageModel: string;
  imageQuality: string;
  // 切り出した頭部の周りを描く大きさ（正方形の一辺の px。16 の倍数）
  imageSize: number;
  judgeModel: string;
  // 1 回の利用で作る枚数の上限（描き直しも数える）
  maxImages: number;
  // 1 日に描く回数の上限（全員の合計と、同じ接続元）。写真の確認で断った分は数えない
  perDay: number;
  perClientPerDay: number;
};

function count(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export function portraitSettings(): PortraitSettings {
  return {
    imageModel: process.env.PORTRAIT_IMAGE_MODEL ?? "gpt-image-2.6-sunburst",
    imageQuality: process.env.PORTRAIT_IMAGE_QUALITY ?? "high",
    imageSize: 1536,
    judgeModel: process.env.PORTRAIT_JUDGE_MODEL ?? "gpt-6.3-astra",
    maxImages: count("PORTRAIT_MAX_IMAGES", 2),
    perDay: count("PORTRAIT_PER_DAY", 20),
    perClientPerDay: count("PORTRAIT_PER_CLIENT_PER_DAY", 10),
  };
}

// 制作を受け付けるか。1 回ごとに費用が掛かるので、公開の環境では、はっきり有効にしたときだけ動かす。
// 手元の開発サーバーでは、キーがあれば動く
export function portraitEnabled(): boolean {
  if (!process.env.OPENAI_API_KEY) return false;
  const flag = process.env.PORTRAIT_ENABLED;
  if (flag !== undefined) return flag === "1";
  return process.env.NODE_ENV === "development";
}
