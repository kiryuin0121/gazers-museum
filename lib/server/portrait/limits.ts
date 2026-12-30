import { createHash, randomBytes } from "node:crypto";

// 回数を数える接続元。IPv6 は 1 つの家や端末が下 64 ビットを自由に変えられるので、上 64 ビットでまとめる
export function clientOf(forwardedFor: string | null): string {
  const address = forwardedFor?.split(",")[0].trim() || "local";
  if (!address.includes(":") || address.includes(".")) return address;
  const [head, tail] = address.split("%")[0].split("::");
  const left = head.split(":").filter(Boolean);
  const right = tail?.split(":").filter(Boolean) ?? [];
  const middle =
    tail === undefined
      ? []
      : Array(Math.max(0, 8 - left.length - right.length)).fill("0");
  return [...left, ...middle, ...right]
    .slice(0, 4)
    .map((part) => Number.parseInt(part, 16).toString(16))
    .join(":");
}

// 制作の回数の上限。1 回ごとに費用が掛かるので、合計と接続元ごとの両方で止める
export interface UsageLimiter {
  // 1 回分を取る。上限に達していれば false
  take(client: string): Promise<boolean>;
}

// サーバーの 1 つのプロセスの中で数える。サーバーが複数に増える公開の環境では、合計の上限がプロセスごとになる。
// 確実に止めるには、同じ形で共有の保存先（DB など）に数える実装へ差し替える
export class ProcessLimiter implements UsageLimiter {
  private day = "";
  private total = 0;
  private clients = new Map<string, number>();
  // 接続元のアドレスは、そのまま持たない
  private salt = randomBytes(16);

  constructor(
    private perDay: number,
    private perClient: number,
  ) {}

  async take(client: string) {
    // 日付は日本時間で区切る（「明日また来てください」と案内するため）
    const today = new Date(Date.now() + 9 * 3600_000)
      .toISOString()
      .slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.total = 0;
      this.clients.clear();
      this.salt = randomBytes(16);
    }
    const key = createHash("sha256")
      .update(this.salt)
      .update(client)
      .digest("base64");
    const used = this.clients.get(key) ?? 0;
    if (this.total >= this.perDay || used >= this.perClient) return false;
    this.total += 1;
    this.clients.set(key, used + 1);
    return true;
  }
}
