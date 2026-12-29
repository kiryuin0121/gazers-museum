import type { Costume } from "@/lib/portrait/costume";

// 頭部の描き替えのプロンプト。仮装ごとの文は costume.json の prompt から入れる。
// 直すときは、落ちた原因に対応する 1 文だけを変え、前と後の絵を並べて良くなったときだけ残す
export function headPrompt(costume: Costume, photoCount: number): string {
  const photos =
    photoCount === 1
      ? "Image 2: a photograph of the real visitor."
      : `Images 2-${photoCount + 1}: photographs of the same real visitor. Image 2 is the front view and decides the face; the others show the sides of the head.`;
  const lines = [
    "INPUTS",
    `Image 1: a crop from an oil painting of the ${costume.prompt.period}, to edit.`,
    photos,
    "",
    "CHANGE ONLY",
    "Replace the sitter's head in image 1 with the visitor. Repaint the face, ears, hair, neck and any beard as this specific person. Nothing of the old sitter's face or hair remains; where the old hair was and the visitor has none, paint the plain background.",
    "",
    "IDENTITY - take from the photographs",
    "Someone who knows the visitor must recognise them at first sight. Copy the exact width and shape of the face, jaw and chin, the fullness of the cheeks and under the chin, the thickness of the neck, the eye shape, eyelid folds and visible eye size, the distance between the eyes, the brows, nose, lips, ears, skin tone, age, wrinkles, moles and marks, hairline, hairstyle including any fringe, hair colour (black hair stays black, not brown), facial hair, and glasses if worn, with the same frame shape. Keep every natural asymmetry on the same side of the picture as in the photographs. The hair keeps its volume, length and place around the face: locks, braids or a fringe that cover the ears, cheeks or brow in the photographs cover them in the painting too, and an ear is shown only if it is visible in the photographs. The hair is no fuller and no longer than in the photographs, also at the nape and behind the ears. Moles and spots stay as small and faint as in the photographs. Do not beautify, slim, sharpen the jawline, lengthen the neck, raise the hairline, lighten the skin, enlarge the eyes, or make the person younger or more like the old sitter.",
    "The photographs were taken at arm's length. Paint the same head as it looks from two metres away, without the lens enlarging the nose.",
    "",
    "POSE",
    "The head keeps the place, size, tilt and slight turn of the old sitter's head: the eyes on the same line, the chin at the same height above the collar. Calm and unsmiling, lips closed, eyes open as far as this person normally opens them, both irises looking straight at the viewer.",
    `The neck enters ${costume.prompt.neck} naturally. ${costume.prompt.hair}`,
    "",
    "KEEP - from image 1, in exactly the same place and size",
    `${costume.prompt.keep}. Do not move, rescale or restyle them.`,
    "",
    "PAINTING",
    `The visitor sat for this painter. The head is painted with the same thin translucent glazes, the same soft transitions, the same warm varnish and the same darkness as image 1, in the same light: ${costume.prompt.light}. The light, white balance, sharpness and noise of the photographs are not copied. The face is painted by the same hand as ${costume.prompt.paintedLike} in image 1: forehead, cheeks, nose and jaw are built from a few broad, clearly separated planes of opaque flesh paint, with thin brown glazes in the shadows and short visible brush hatching where the planes meet. Every oily, camera-like skin reflection of the photograph is replaced by a soft, matt, pale stroke of lead white. There are no pores, no photographic skin grain and no wet glints on the skin, lips or eyelids. Stubble is a soft grey-brown glaze with only a few painted strokes, not individual hairs; wrinkles are single soft brush touches. Lips and eyelids have drawn, slightly firm contours, as in a panel by ${costume.prompt.master}. Hair is painted as soft, broad masses with a few brush-drawn strands, not as separate photographic hairs. If glasses are worn, the lenses are clear, without reflections, and both eyes are fully visible through them.`,
  ];
  return lines.join("\n");
}

// 自動の判定で落ちた絵を、指摘された所だけ直すプロンプト。
// 白紙から描き直すと、合っていた所まで変わり、別の所で落ちることを繰り返す
export function revisionPrompt(
  costume: Costume,
  photoCount: number,
  // 直す所（英語の短い文）
  fixes: string[],
): string {
  return [
    "INPUTS",
    `Image 1: a crop from an oil painting of the ${costume.prompt.period} that shows a real visitor, to edit.`,
    photoCount === 1
      ? "Image 2: a photograph of the visitor."
      : `Images 2-${photoCount + 1}: photographs of the visitor. Image 2 is the front view.`,
    "",
    "CHANGE ONLY",
    ...fixes.map((fix) => `- ${fix}`),
    "Make each change just large enough to match the photographs, and no larger.",
    "",
    "KEEP",
    "Everything else of image 1 stays exactly as it is: the identity, the position, size and tilt of the head, the eyes and the direction of the gaze, the expression, the brushwork, the light and the varnish.",
    `Also keep, in exactly the same place and size: ${costume.prompt.keep}.`,
    "",
    "PAINTING",
    "Every changed part is painted by the same hand as the rest of image 1: thin, matt, opaque layers with soft brush marks, without pores, photographic grain or wet glints.",
  ].join("\n");
}
