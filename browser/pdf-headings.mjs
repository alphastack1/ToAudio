import { brokenSpacing } from "./quality.mjs";

const letters = (s) => s.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
const folio =
  /^(?:\d{1,4}|(?=[ivxlcdm]+$)m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3}))$/i;

export function matchesTitle(text, title) {
  return (
    !!title && letters(title).length >= 4 && letters(text) === letters(title)
  );
}

function titleCandidates(text) {
  const tokens = text.trim().split(/\s+/u);
  if (tokens.length < 2) return [];
  const names = [];
  if (folio.test(tokens[0])) names.push([tokens.slice(1).join(" "), tokens[0]]);
  if (folio.test(tokens.at(-1)))
    names.push([tokens.slice(0, -1).join(" "), tokens.at(-1)]);
  return names;
}

export function runningTitle(text, titles, atEdge, opening) {
  if (!atEdge || opening) return false;
  return titleCandidates(text).some(([name]) =>
    titles.some((title) => matchesTitle(name, title)),
  );
}

function folioValue(label) {
  if (/^\d+$/.test(label)) return Number(label);
  const digits = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  const values = Array.from(label.toLowerCase(), (letter) => digits[letter]);
  return values.reduce((sum, n, i) => sum + (n < values[i + 1] ? -n : n), 0);
}

// Unbookmarked PDFs can establish their own running titles from distinct
// folios on three pages in the same narrow margin band.
export function repeatedRunningTitles(pages) {
  const patterns = new Map();
  for (const { n, lines, h } of pages) {
    for (const line of lines) {
      const band = line.y / h;
      if (band > 0.12 && band < 0.9) continue;
      for (const [name, number] of titleCandidates(line.text)) {
        if (name.length > 120 || !/\p{L}{2}/u.test(letters(name))) continue;
        if (
          /^(?:chapter|part|table|figure|section|act|slide|appendix|step)$/i.test(
            letters(name),
          )
        )
          continue;
        const key =
          letters(name) +
          "/" +
          Math.round(band * 40) +
          "/" +
          (n - folioValue(number));
        if (!patterns.has(key))
          patterns.set(key, { name, folios: new Set(), pages: new Set() });
        const row = patterns.get(key);
        row.folios.add(number);
        row.pages.add(n);
      }
    }
  }
  return [...patterns.values()]
    .filter((row) => row.pages.size >= 3 && row.folios.size >= 3)
    .map((row) => row.name);
}

// Old transcripts may have no bounding box. Re-read the native line and its
// position before omitting anything. User-confirmed passages are immutable.
export async function cleanSavedHeadings(doc, pageLines, marks) {
  for (const chapter of doc.chapters) {
    const kept = [];
    for (const b of chapter.blocks) {
      const page = Number(/^Page (\d+)$/.exec(b.source)?.[1]);
      const titles = [doc.title, chapter.title];
      const opening = marks.has(page);
      if (!page || b.reviewed || b.chapterHeading || b.role === "quote") {
        kept.push(b);
        continue;
      }
      const isHeader = runningTitle(b.text, titles, true, opening);
      const isTitle =
        opening &&
        brokenSpacing(b.text) &&
        matchesTitle(b.text, marks.get(page));
      if (isHeader || isTitle) {
        const { lines, h } = await pageLines(page);
        const found = lines.some(
          (l) =>
            matchesTitle(l.text, b.text) &&
            (isHeader ? l.y < h * 0.14 || l.y > h * 0.89 : l.y < h * 0.45),
        );
        if (found && (isHeader || matchesTitle(chapter.title, b.text))) {
          // The chapter name is already spoken by the narration planner.
          (doc.layoutEdits ||= []).push({
            source: b.source,
            before: b.text,
            after: "",
            reason: isHeader
              ? "Running title and page number"
              : "Chapter title already supplied by the PDF outline",
          });
          continue;
        }
      }
      kept.push(b);
    }
    chapter.blocks = kept;
  }
}
