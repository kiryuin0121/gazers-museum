import list from "@/data/costumes.json";

// 仮装 1 種類の設定（services/portrait/costumes/<id>/costume.json）。
// 原画とこの設定を足すだけで仮装を増やせるように、処理のコードには仮装の名前を書かない（services/portrait/README.md）
export type Costume = {
  id: string;
  // 展示の題名と、来館者に見せる仮装の名前
  title: string;
  label: string;
  // 絵の実寸（cm）と、額縁（lib/railFrames.ts の id）。同じ枠に掛け替えるので、どの仮装も同じ値にする
  physicalSizeCm: { width: number; height: number };
  frame: string;
  // 原画の画素数
  size: { width: number; height: number };
  // 来館者の顔に描き替える正方形の範囲（原画の px）。ここだけを切り出して画像の編集に渡す
  headCrop: { x: number; y: number; size: number };
  // 描かれた目のおおよその位置（絵の左上を原点とした 0〜1）。鑑賞の視点を置くのに使う
  eyesAt: { x: number; y: number };
  prompt: {
    // 原画の時代（例: 1530s）と、手本にする画家
    period: string;
    master: string;
    // 首が入っていく物（例: the linen collar）
    neck: string;
    // 顔の筆づかいの手本にする、原画の中の物。描く指示と、判定で並べて見る物
    paintedLike: string;
    judgedBeside: string;
    // 切り出した範囲に写る、残す物
    keep: string;
    // 髪が衣装のどこにどう掛かるか
    hair: string;
    // 光の向きと、背景
    light: string;
  };
};

// 画面に渡す分（プロンプトは出さない）
export type PublicCostume = Omit<Costume, "prompt">;

// 選べる仮装（tools/portraits/build-costume.ts が書き出す）。先頭の絵を、来館者の絵が出来るまで掛けておく
export const costumes: PublicCostume[] = list;

// 仮装ごとの素材（tools/portraits/build-costume.ts が書き出す）
export function costumeFiles(id: string) {
  const dir = `/costumes/${id}`;
  return {
    // 原画（人物は架空の人）。頭部の外は、この画素をそのまま使う
    base: `${dir}/base.webp`,
    // 頭部を差し替える範囲（白 = 来館者の絵。縁はぼかしてある）。原画と同じ縦横比
    mask: `${dir}/mask.webp`,
    // 頭部がまだ下描きのままの絵。来館者の絵が出来るまで額縁に掛けておく
    unfinished: `${dir}/unfinished.webp`,
    // その絵の、下地が見えている範囲（白）
    bare: `${dir}/bare.webp`,
    // 表面の素材（tools/portraits/surface.py）: ひびの凹凸、ひびの線の濃さ、下描きから仕上がるときの順番
    craquelure: `${dir}/craquelure-normal.webp`,
    cracks: `${dir}/cracks.webp`,
    reveal: `${dir}/reveal.webp`,
  };
}
