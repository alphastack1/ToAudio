const tempo = {
  neutral: 1,
  reflective: 0.94,
  quotation: 0.96,
  enumeration: 0.97,
  emphasis: 0.92,
};
export const block = (text, role = "paragraph", source = "", gap = 0) => ({
  text: text.trim(),
  role,
  source,
  gap,
  delivery: "neutral",
});
export function chunks(text, max = 260) {
  const pieces = [];
  let current = "";
  const sentences =
    typeof Intl.Segmenter === "function"
      ? Array.from(
          new Intl.Segmenter("en", { granularity: "sentence" }).segment(text),
          (part) => part.segment,
        )
      : [text];
  for (const clause of sentences) {
    const normalized = clause.trim();
    if (!normalized) continue;
    if (current && current.length + normalized.length + 1 > max) {
      pieces.push(current);
      current = "";
    }
    for (const word of normalized.split(/\s+/)) {
      if (word.length > max)
        throw Error(
          "A passage contains an unusually long word. Edit the narration text to continue.",
        );
      if (current && current.length + word.length + 1 > max) {
        pieces.push(current);
        current = "";
      }
      current += (current ? " " : "") + word;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}
export function score(chapter) {
  const segments = [];
  const passages = chapter.blocks[0]?.chapterHeading
    ? chapter.blocks
    : [block(chapter.title, "heading"), ...chapter.blocks];
  for (const b of passages) {
    if (segments.length && b.gap > 0)
      segments.at(-1).pause = Math.max(segments.at(-1).pause, b.gap);
    const units = chunks(b.text);
    units.forEach((text, i) =>
      segments.push({
        text,
        tempo:
          b.role === "heading" && b.delivery === "neutral"
            ? 0.96
            : (tempo[b.delivery] ?? 1),
        pause:
          i < units.length - 1
            ? 0.08
            : ({
                heading: 0.78,
                quote: 0.52,
                list: 0.38,
                caption: 0.54,
                section: 0.82,
              }[b.role] ?? 0.32),
      }),
    );
  }
  return segments;
}
export function cueCandidates(blocks) {
  // Choose examples across the chapter; structural pauses still apply to all blocks.
  const eligible = blocks.filter((b) => !b.review && b.text.length >= 24);
  if (eligible.length <= 6) return eligible;
  const chosen = [];
  const sections = Math.min(12, Math.ceil(eligible.length / 4));
  for (let section = 0; section < sections; section++) {
    const area = eligible.slice(
      Math.floor((section * eligible.length) / sections),
      Math.floor(((section + 1) * eligible.length) / sections),
    );
    const priority = (b) =>
      (["list", "quote", "heading"].includes(b.role) ? 4 : 0) +
      (/[?!“”]/.test(b.text) ? 2 : 0) +
      (b.gap >= 0.6 ? 1 : 0);
    chosen.push(
      area.reduce((best, b) => (priority(b) > priority(best) ? b : best)),
    );
  }
  return chosen;
}
export function applyCues(blocks, data) {
  if (!Array.isArray(data?.cues)) return;
  for (const cue of data.cues.slice(0, 3))
    if (
      Number.isInteger(cue.id) &&
      blocks[cue.id] &&
      Object.hasOwn(tempo, cue.delivery)
    )
      blocks[cue.id].delivery = cue.delivery;
}
export function compareAnchors(text, result) {
  const norm = (s) =>
    (s || "")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(" ") || "";
  const first = norm(result?.first),
    last = norm(result?.last),
    body = norm(text),
    at = body.indexOf(first);
  return (
    first !== last &&
    first.split(" ").length >= 3 &&
    last.split(" ").length >= 3 &&
    at >= 0 &&
    body.indexOf(last, at + first.length) >= 0
  );
}
