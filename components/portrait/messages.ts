import type { CommissionStage } from "@/lib/portrait/commission";
import type { PhotoIssue } from "@/lib/portrait/photo";
import type { PortraitFailure } from "@/lib/portrait/protocol";

// 撮影と制作の画面の文言
// カメラで撮るときの案内
export const CAMERA_ISSUES: Record<PhotoIssue, string> = {
  none: "枠に顔を合わせてください",
  many: "1 人で写ってください",
  far: "もう少し近づいてください",
  near: "少し離れてください",
  outside: "頭全体が入るようにしてください",
  turned: "正面を向いてください",
  tilted: "頭をまっすぐにしてください",
  closed: "目を開けてください",
  dark: "顔が暗いので、明るい方を向いてください",
  bright: "光が強いので、少し向きを変えてください",
  blurry: "ぶれています。動かずにいてください",
};

// 選んだ写真が使えない理由
export const FILE_ISSUES: Record<PhotoIssue, string> = {
  none: "顔が見つかりません",
  many: "2 人以上写っています",
  far: "顔が小さく写っています",
  near: "顔が大きく写りすぎています",
  outside: "頭の一部が切れています",
  turned: "顔が正面を向いていません",
  tilted: "頭が傾いています",
  closed: "目が閉じています",
  dark: "顔が暗く写っています",
  bright: "顔が明るすぎます",
  blurry: "ぶれています",
};

// 顔の検出の準備（通信で読む）ができなかった。写真やカメラのせいではない
export const NOT_PREPARED =
  "写真を確かめる準備ができませんでした。通信の状態を確かめて、もう一度試してください";

export const STAGES: Record<CommissionStage, string> = {
  checking: "写真を確認しています",
  painting: "肖像を描いています",
  inspecting: "似ているか確かめています",
  framing: "額に入れています",
};

export const TROUBLES = {
  unreadable:
    "前に描いた絵を開けませんでした。消して、新しく描くことができます",
  // 多くは通信の失敗で、絵は無事。隣の「絵を外して消す」を慌てて押さないように、残っていることを伝える
  unshown:
    "あなたの絵を表示できませんでした。絵はブラウザに残っています。通信の状態を確かめて、ページを読み込み直してください",
  unsaved: "この絵はブラウザに保存できませんでした。ページを閉じると消えます",
  undeleted:
    "絵のデータを端末から消せませんでした。ブラウザの設定で、このサイトのデータを消してください",
};

export const FAILURES: Record<PortraitFailure, string> = {
  minor:
    "自動の年齢確認を通らなかったため、描けませんでした。判定は間違うことがあります。18 歳以上の方は、別の写真で試してください",
  photo:
    "この写真からは描けませんでした。1 人で写り、顔が隠れていない、明るい写真で試してください",
  likeness: "あなたに似た絵になりませんでした。別の写真で試してください",
  limit: "今日の受け付けは終わりました。明日また来てください",
  closed: "いまは肖像の制作を受け付けていません。時間をおいて試してください",
  failed:
    "途中で止まってしまいました。もう一度試すか、別の写真を使ってください",
};
