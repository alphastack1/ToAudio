import { block } from "./pacing.mjs";

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 0;
};

export function scanParagraphs(result, source) {
  if (!result.lines?.length)
    return result.text
      .split(/\n\s*\n/)
      .filter((t) => t.trim())
      .map((t) =>
        block(t.trim().replace(/\s+/g, " "), "paragraph", source, 0.32),
      );
  const lines = [];
  for (const line of result.lines) {
    const words = line.words || [];
    if (!words.length) continue;
    const height = Math.max(5, median(words.map((w) => w.bbox.y1 - w.bbox.y0)));
    // Marks on a scan border are often attached to the nearest printed line.
    // Only trim an isolated edge fragment separated by a large blank gap.
    const kept = words.filter((w, i) => {
      if (words.length < 3 || (i !== 0 && i !== words.length - 1)) return true;
      const gap =
        i === 0
          ? words[1].bbox.x0 - w.bbox.x1
          : w.bbox.x0 - words[i - 1].bbox.x1;
      const slim =
        /^[^\p{L}\p{N}]+$|^[iIl|]$/u.test(w.text) ||
        (w.text.length <= 2 && w.confidence < 75);
      return !slim || gap < 4.5 * height;
    });
    const text = line.corrected
      ? line.text.trim()
      : kept.map((w) => w.text.trim()).join(" ");
    if (
      !/[\p{L}\p{N}]/u.test(text) ||
      /^[-—_\s]*(?:more|nore|rnore)[-—_\s]*[^\p{L}\p{N}]*$/iu.test(text) ||
      (words.length <= 3 &&
        (text.match(/[—_]/g) || []).length >= 2 &&
        line.confidence < 55) ||
      (/^[\s—-]+[\divxlco]{1,4}[\s—-]+$/i.test(text) && line.confidence < 60)
    )
      continue;
    const uncertain = kept.filter(
      (w) =>
        /\p{L}/u.test(w.text) &&
        (w.confidence < 35 ||
          (w.confidence < 90 && /^(?:[01][a-z]|[a-z][01])$/i.test(w.text))),
    );
    lines.push({
      text,
      uncertain,
      x: kept[0].bbox.x0,
      y: median(kept.map((w) => w.bbox.y1)),
      height,
    });
  }
  const steps = lines
    .slice(1)
    .map((l, i) => l.y - lines[i].y)
    .filter((v) => v > 0);
  const baseline = median(steps);
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i],
      prev = lines[i - 1];
    const newPara =
      !prev ||
      l.y <= prev.y ||
      (baseline && l.y - prev.y > baseline * 1.3) ||
      (l.x - prev.x > l.height * 1.8 && /[.!?:]["”]?$/.test(prev.text));
    if (newPara)
      blocks.push(block(l.text, "paragraph", source, prev ? 0.4 : 0));
    else {
      const last = blocks.at(-1);
      last.text =
        /[\u00ad-]$/.test(last.text) && /^[a-z]/.test(l.text)
          ? last.text.slice(0, -1) + l.text
          : last.text + " " + l.text;
    }
    if (l.uncertain.length) {
      const passage = blocks.at(-1);
      (passage.uncertainWords ||= []).push(...l.uncertain.map((w) => w.text));
      passage.review =
        "Check the highlighted passage against the scanned page. OCR found an uncertain word.";
    }
  }
  return blocks;
}
