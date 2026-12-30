# 来館者の肖像

来館者の写真 1 枚から、仮装した油絵を描いて展示する機能の、仮装の素材と手引きです。

## 流れ

1. ブラウザが写真の条件（向き、大きさ、明るさ、ぶれ）を調べ、頭の周りだけを切り出した JPEG を送る（`lib/portrait/{photo,capture}.ts`）。カメラでは良い写真へ案内するが、選んだ写真や自分で撮った写真は、描けないほど悪いものだけを断る
2. サーバーが写真を確認し、描けないとはっきり分かるもの（顔が隠れている、画面を撮った写真など）だけを断る。年齢は判定せず、18 歳以上であることは本人の申告による（`lib/server/portrait/judge.ts`）
3. サーバーが OpenAI の画像編集に、仮装の原画の頭部の切り出しと写真を渡す。出来た頭部は自動で判定し、落ちたら指摘された所だけを直した絵を作る。上限の枚数で直す所が残ったら、その中で一番良い絵を渡す。別人に見える絵と、目を動かせない絵しか無いときだけ断る（`lib/server/portrait/`、`app/api/portraits/route.ts`）
4. ブラウザの Worker が、頭部を原画に合成し、視線とまばたきのための層を作る（`lib/portrait/{compose,brush,eyeLayers,build}.ts`）。頭の周りより外は、合格済みの原画の画素のまま
5. ブラウザの中（IndexedDB）に保存し、隣の部屋の 1 枚目の額縁に掛ける（`stores/portrait.ts`、`components/canvas/NextRoom.tsx`）

サーバーは、写真も絵も保存しません。

## 設定（環境変数）

| 変数 | 既定 | 内容 |
|---|---|---|
| `OPENAI_API_KEY` | なし | 無ければ、制作の入口を出さない |
| `PORTRAIT_ENABLED` | 開発時は有効、本番は無効 | 本番で受け付けるには `1` |
| `PORTRAIT_MAX_IMAGES` | `2` | 1 回の利用で作る枚数の上限（描き直しも数える）。1 枚 約 $0.10 |
| `PORTRAIT_PER_DAY` / `PORTRAIT_PER_CLIENT_PER_DAY` | `20` / `10` | 1 日に描く回数の上限（全員の合計 / 接続元ごと）。写真の確認で断った分は数えない（確認だけの回数にも、これより緩い上限がある） |
| `PORTRAIT_IMAGE_MODEL` / `PORTRAIT_IMAGE_QUALITY` / `PORTRAIT_JUDGE_MODEL` | `lib/server/portrait/settings.ts` | モデルと画質 |

回数はサーバーの 1 つのプロセスの中で数えています。Vercel のようにサーバーが増減する環境では、上限がプロセスごとになり、再起動で 0 に戻ります。本番で有効にする前に、`UsageLimiter`（`lib/server/portrait/limits.ts`）を共有の保存先に数える実装へ差し替え、OpenAI の側でも利用額の上限を設定してください。

本番で有効にする前に、公開先の環境で次も確かめてください。

- 接続元は `x-forwarded-for` の先頭で見分けています（IPv6 は上 64 ビット）。Vercel はこのヘッダーを上書きします。ほかの公開先で前段が上書きしないと、来館者が値を偽って、接続元ごとの上限を抜けられます（合計の上限は効きます）。
- 来館者が「制作をやめる」を押したとき、サーバーの `request.signal` に中止が届くこと。届かないと、描き直しの費用まで掛かります。Vercel では `vercel.json` の `supportsCancellation` で有効にしています。

## 仮装を足す

コードに仮装の名前は書きません。フォルダを 1 つ足します。

1. `services/portrait/costumes/<id>/` に次を置く
   - `original.png`: 原画。頭部は、どの来館者の顔にも替えやすい正面寄りの向き
   - `mask.png`: 原画と同じ大きさ。白 = 来館者の頭と髪に替える範囲
   - `unfinished-head.png`: 頭部が下描きのままの切り出し（来館者の絵が出来るまで掛けておく絵）
   - `costume.json`: 大きさ、頭部の切り出しの範囲、目の位置、原画の時代・画家・残す物などの説明（英語。描く指示と判定に入る）。形は `lib/portrait/costume.ts`
2. `python tools/portraits/surface.py <id>`（ひび割れと、下描きに色が入る順番）
3. `bun tools/portraits/build-costume.ts <id>`（表示用の画像と、仮装の一覧）

選べる仮装が 2 つ以上になると、撮影の画面に選択欄が出ます。どの仮装も同じ枠に掛けるので、`physicalSizeCm` と `frame` は同じ値にします。近寄る位置は一覧の先頭の仮装の `eyesAt` で決まるので、目の高さもそろえます。

## 会員登録を足すとき

- 絵の保存と読み出しは `PortraitStore`（`lib/portrait/store.ts`）だけを通ります。サーバーに保存する実装を足し、`portraitStore()` で選び分けます
- 絵は 1 枚ごとに固有の ID を持ち、画像と目の設定をまとめて 1 件として扱います

## 確かめ方

| スクリプト | 内容 |
|---|---|
| `tools/portraits/try.ts` | 写真のファイルから、本番と同じ手順で頭部を描く（費用が掛かり、`costs.md` に記録される） |
| `tools/portraits/photo-check.ts` | 写真の確認が、描ける写真を断っていないかを確かめる |
| `tools/portraits/judge-check.ts` | 自動の判定を、合否の分かっている絵で確かめる |
| `tools/portraits/layers.ts` | 頭部の絵から、合成と目の層を作って書き出す |
| `tools/review/portrait_flow.py` | 同意から展示までを画面で通し、視線とまばたきを撮る（生成は仮の応答に差し替え） |

試験には架空の人物の画像だけを使います。
