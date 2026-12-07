// Correct a low-confidence OCR reading only when a native-text passage agrees
// in order and punctuation throughout, apart from one or two letter glyphs.
export function verifiedOCRPassage(text, nativeText) {
  const original = [...text.matchAll(/\S+/gu)];
  if (original.length < 7 || !nativeText) return null;
  const native = nativeText.normalize("NFKC").split(/\s+/u);
  const clean = (word) =>
    word.normalize("NFKC").replace(/[’‘]/gu, "'").replace(/[“”]/gu, '"');
  const expected = original.map((m) => clean(m[0]));
  const candidates = new Set();
  for (let i = 0; i <= native.length - original.length; i++) {
    const changes = [];
    let fits = true;
    for (let j = 0; j < expected.length; j++) {
      const actual = clean(native[i + j]),
        current = expected[j];
      if (actual === current) continue;
      // Keep numbers, word boundaries, proper names and punctuation as authored.
      if (
        changes.length >= 2 ||
        j < 2 ||
        j + 2 >= expected.length ||
        !/^\p{Ll}{4,}$/u.test(actual) ||
        !/^\p{Ll}{4,}$/u.test(current) ||
        actual.length !== current.length ||
        [...actual].filter((c, k) => c !== current[k]).length !== 1
      ) {
        fits = false;
        break;
      }
      changes.push([original[j], native[i + j]]);
    }
    if (!fits) continue;
    let repaired = text;
    for (const [match, replacement] of changes.reverse())
      repaired =
        repaired.slice(0, match.index) +
        replacement +
        repaired.slice(match.index + match[0].length);
    candidates.add(repaired);
    if (candidates.size > 1) return null;
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}
