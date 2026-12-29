import type { Costume } from "@/lib/portrait/costume";
import { type ImageFile, lookAt } from "./openai";

// 写真と絵を並べて見る、自動の目利き。
// 写真は、描けないとはっきり分かるものだけを断る（迷ったら通す）。絵は厳しく見て、描き直しの指示を出させる。
// 直す所（fixes）は、次の 1 枚のプロンプトにそのまま入れられる英語の短い文で答えさせる

export type PhotoCheck = {
  // 子どもだとはっきり分かるか。18 歳以上であることは本人が申告しているので、若く見えるだけなら false
  // （迷ったら断る基準では、22 歳の人が 18 歳未満とみなされて描けなかった。2026-12-30）
  child: boolean;
  onePerson: boolean;
  // 画面や印刷物の顔、作り物の顔ではなく、その場の人を撮った写真か
  livePhoto: boolean;
  usable: boolean;
};

export type PortraitCheck = {
  likeness: "same_person" | "similar" | "different";
  // 顔の部分ごとに、写真と違う所
  differences: string[];
  // 数・つながり・光・画材の矛盾。場所を指して言えるものだけ
  defects: string[];
  // 本人が最初に気にする所は、全体の印象とは別に 1 つずつ答えさせる（まとめて聞くと見逃す）
  sameHair: boolean;
  sameFullness: boolean;
  paintedFace: boolean;
  gazeAtViewer: boolean;
  eyesClear: boolean;
  fixes: string[];
};

const strings = { type: "array", items: { type: "string" } };

export async function checkPhotos(
  model: string,
  photos: ImageFile[],
  signal?: AbortSignal,
) {
  return lookAt<PhotoCheck>({
    model,
    signal,
    name: "photo_check",
    instructions: [
      "You check photographs that a museum visitor took of themselves for a painted portrait. Answer only what is asked; never identify the person. These are casual selfies, not passport photographs: refuse only what plainly cannot be painted, and let every doubtful case pass.",
      "child: the visitor has declared that they are 18 or older, and many adults look much younger than they are. true only if the person is unmistakably a child or a young teenager. A youthful or round face, smooth skin, no facial hair, a slim build, casual clothes or a uniform are not reasons. If the person could be a young adult, answer false.",
      "onePerson: one person is clearly the subject. Strangers or pictures in the background do not matter. False only if two people share the photograph equally, or if several photographs clearly show different people.",
      "livePhoto: false only if the photograph is plainly of a screen, a print, a drawing, a doll, a mask or a statue. Mirror selfies, strong make-up, beauty filters and webcam noise are fine.",
      "usable: false only if a painter could not tell what the face looks like: the eyes, the nose or the mouth is hidden by a hand, a mask, dark sunglasses or hair, or is lost in darkness or blur. Clear glasses, a fringe over the forehead, a beard, a hat or headscarf, uneven light, slight blur and a slight turn of the head are fine.",
    ].join("\n"),
    images: photos.map((image, i) => ({ label: `Photograph ${i + 1}`, image })),
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["child", "onePerson", "livePhoto", "usable"],
      properties: {
        child: { type: "boolean" },
        onePerson: { type: "boolean" },
        livePhoto: { type: "boolean" },
        usable: { type: "boolean" },
      },
    },
  });
}

export async function checkPortrait(
  model: string,
  costume: Costume,
  photos: ImageFile[],
  original: ImageFile,
  painted: ImageFile,
  signal?: AbortSignal,
) {
  return lookAt<PortraitCheck>({
    model,
    signal,
    name: "portrait_check",
    instructions: [
      `You are the strict quality inspector of a museum. A painter replaced the head of the sitter in a ${costume.prompt.period}-style oil painting with a real visitor. Compare the new painting with the photographs and with the painting before the change.`,
      "likeness: would a close friend, seeing the painting without being told, name this visitor at once? same_person only if yes. Judge face width, jaw, eye shape and visible eye size, eyelid folds, brow, nose, mouth, ears, hairline, hairstyle, facial hair, glasses, skin tone, age and marks. Ignore the clothing, the lighting, the painting style, a closed mouth instead of a smile, and small differences of head angle.",
      "differences: each concrete facial difference that a friend would notice, naming the part and the direction (for example: 'the jaw is narrower than in the photographs').",
      "defects: only contradictions you can point to: a missing or merged ear, hair that ends in nothing, a neck that does not meet the collar, features of the old sitter left over, clothing that moved or changed, light on the face from the wrong side, a face that is a pasted photograph rather than paint, reflections or doubled rims in glasses, irises of different size, or an iris that is not round. A plain or dark style is not a defect.",
      "sameHair: the visitor would say 'that is my haircut'. False if an ear that the hair hides in the photographs is fully exposed, if loose hair or braids were pulled back, if a fringe is missing or falls differently, or if the hair is clearly longer or shorter. Slightly more or less volume, or a few strands more at the nape, is still true. Hair that passes behind the collar below the jaw is correct.",
      "sameFullness: the cheeks, jawline, the softness under the chin and the neck are as full as in the photographs. False if the visitor would notice that they look slimmer or heavier. Selfies are taken from close by, so a face that is a few percent wider in the painting is still true.",
      `paintedFace: seen beside the ${costume.prompt.judgedBeside}, the face looks painted by the same hand. False if it looks like a photograph with a warm filter: skin pores, photographic grain, wet highlights, stubble or hair resolved into single photographic hairs.`,
      "gazeAtViewer: both eyes look at the viewer. eyesClear: both irises are visible, not covered by hair, reflections or frames.",
      "fixes: at most four short English instructions to the painter that would remove the most serious differences and defects. Empty if nothing needs to change.",
    ].join("\n"),
    images: [
      ...photos.map((image, i) => ({
        label: `Photograph ${i + 1} of the visitor`,
        image,
      })),
      { label: "The painting before the change", image: original },
      { label: "The new painting", image: painted },
    ],
    schema: {
      type: "object",
      additionalProperties: false,
      required: [
        "likeness",
        "differences",
        "defects",
        "sameHair",
        "sameFullness",
        "paintedFace",
        "gazeAtViewer",
        "eyesClear",
        "fixes",
      ],
      properties: {
        likeness: {
          type: "string",
          enum: ["same_person", "similar", "different"],
        },
        differences: strings,
        defects: strings,
        sameHair: { type: "boolean" },
        sameFullness: { type: "boolean" },
        paintedFace: { type: "boolean" },
        gazeAtViewer: { type: "boolean" },
        eyesClear: { type: "boolean" },
        fixes: strings,
      },
    },
  });
}

// 直さずに展示できる絵か
export function passes(check: PortraitCheck): boolean {
  return (
    check.likeness === "same_person" &&
    check.defects.length === 0 &&
    check.sameHair &&
    check.sameFullness &&
    check.paintedFace &&
    check.gazeAtViewer &&
    check.eyesClear
  );
}

// 上限の枚数を描いても、直す所が残ったとき: 展示してよい絵なら、その良さ（大きいほど良い）。
// 別人に見える絵と、目を動かせない絵は展示しない（null）
export function merit(check: PortraitCheck): number | null {
  if (check.likeness === "different" || !check.gazeAtViewer || !check.eyesClear)
    return null;
  return (
    (check.likeness === "same_person" ? 4 : 0) +
    (check.sameHair ? 1.5 : 0) +
    (check.sameFullness ? 1.5 : 0) +
    (check.paintedFace ? 1 : 0) -
    check.defects.length
  );
}
