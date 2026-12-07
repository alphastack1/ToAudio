const scatteredLetters = /(?:\b[A-Za-z]\b[ \t]+){2,}\b[A-Za-z]\b/gu;

export function brokenSpacing(text) {
  return [...text.matchAll(scatteredLetters)].some(
    ([run]) => /[a-z]/.test(run) || run.trim().split(/\s+/).length >= 4,
  );
}

// Propose word boundaries from a second reading. Every non-space character,
// including case, punctuation, dates and identifiers, must remain identical.
export function verifiedSpacing(text, evidence) {
  if (!brokenSpacing(text)) return text;
  const compact = text.replace(/\s+/gu, "");
  if (compact.length < 4 || !evidence) return null;
  const words = evidence.trim().split(/\s+/u);
  const candidates = new Set();
  for (let start = 0; start < words.length; start++) {
    let joined = "";
    for (
      let end = start;
      end < words.length && joined.length < compact.length;
      end++
    ) {
      joined += words[end];
      if (!compact.startsWith(joined)) break;
      if (joined === compact) {
        const line = words.slice(start, end + 1).join(" ");
        if (!brokenSpacing(line)) candidates.add(line);
      }
    }
  }
  return candidates.size === 1 ? candidates.values().next().value : null;
}

// A page can contain other OCR mistakes outside a split word. Compare each
// run with its immediate neighbors so unrelated damage does not veto a repair.
export function recoverSpacing(text, evidence) {
  const whole = verifiedSpacing(text, evidence);
  if (whole || !evidence) return whole;
  let changed = false;
  const repaired = text.replace(scatteredLetters, (run, offset) => {
    if (!brokenSpacing(run)) return run;
    const left = text.slice(0, offset).match(/\S+\s*$/u)?.[0] || "";
    const right = text.slice(offset + run.length).match(/^\s*\S+/u)?.[0] || "";
    if (!left && !right) return run;
    const match = verifiedSpacing(left + run + right, evidence);
    if (!match || !match.startsWith(left) || !match.endsWith(right)) return run;
    changed = true;
    return match.slice(left.length, right.length ? -right.length : undefined);
  });
  return changed && !brokenSpacing(repaired) ? repaired : null;
}

export function samplePages(pages) {
  if (!pages.length) return [];
  const limit = Math.min(4, Math.ceil(Math.sqrt(pages.length / 3)));
  const ranked = pages.filter((p) => p.complex);
  const choices = new Set();
  if (ranked.length) choices.add(ranked[Math.floor(ranked.length / 2)]);
  if (limit === 1) choices.add(pages[0]);
  else
    for (let i = 0; i < limit; i++)
      choices.add(pages[Math.round((i * (pages.length - 1)) / (limit - 1))]);
  return [...choices].slice(0, limit).sort((a, b) => a.n - b.n);
}

/** Cross-check a native text layer against independently recognized pixels. */
export function visuallyMatches(script, recognized) {
  const words = (text) =>
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) || [];
  const source = words(script),
    reading = words(recognized);
  // Short headings and epigraphs can be verified in full. A printed capital I
  // is often recognized as a standalone bar. Preserve the native character.
  if (source.length >= 4 && source.length <= 20) {
    const tokens = words(recognized.replace(/(?<!\S)[|](?!\S)/gu, "I"));
    if (
      tokens.some((_, i) => source.every((word, j) => tokens[i + j] === word))
    )
      return true;
  }
  if (source.length < 12 || reading.length < 12) return false;
  // Spread nonoverlapping four-word anchors across the entire page. Advancing
  // the cursor prevents a reversed column or repeated phrase from passing.
  const count = Math.min(12, Math.floor(source.length / 4));
  let hits = 0,
    cursor = 0;
  const matched = [];
  for (let i = 0; i < count; i++) {
    const at = Math.round((i * (source.length - 4)) / (count - 1));
    const anchor = source.slice(at, at + 4);
    let found = false;
    for (let j = cursor; j <= reading.length - 4; j++) {
      if (anchor.every((w, k) => w === reading[j + k])) {
        cursor = j + 4;
        found = true;
        break;
      }
    }
    if (found) hits++;
    matched.push(found);
  }
  return (
    hits >= Math.ceil(count * 0.75) &&
    matched.slice(0, Math.ceil(count / 3)).some(Boolean) &&
    matched.slice(-Math.ceil(count / 3)).some(Boolean)
  );
}
