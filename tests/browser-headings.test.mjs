import test from "node:test";
import assert from "node:assert/strict";
import {
  matchesTitle,
  runningTitle,
  repeatedRunningTitles,
  cleanSavedHeadings,
} from "../browser/pdf-headings.mjs";
import { recoverSpacing } from "../browser/quality.mjs";

test("numbered running heads need a title match and a margin on a continuation page", () => {
  const titles = ["Preface", "The Society of Positivity"];
  for (const value of ["viii P R E F A C E", "THE SOCIETY OF POSITIVITY 3"]) {
    assert.ok(runningTitle(value, titles, true, false));
    assert.ok(!runningTitle(value, titles, false, false));
    assert.ok(!runningTitle(value, titles, true, true));
  }
  assert.ok(!runningTitle("Apollo 11", ["Apollo 11"], true, false));
  assert.ok(!runningTitle("8 Original paragraph", titles, true, false));
  assert.ok(matchesTitle("P R E F A C E", "Preface"));
});

test("unbookmarked running heads require matching page progression", () => {
  const pages = [2, 4, 6].map((n) => ({
    n,
    h: 800,
    lines: [
      { text: "Book title " + (n + 8), y: 21 },
      { text: "Chapter " + n, y: 19 },
      { text: "Different " + 2 * n, y: 20 },
      { text: "Footnote " + n, y: 450 },
    ],
  }));
  assert.deepEqual(repeatedRunningTitles(pages), ["Book title"]);
});

test("saved scripts omit confirmed running heads and preserve user edits and body text", async () => {
  const title = "Preface",
    text = "viii P R E F A C E";
  const doc = {
    title: "Example",
    chapters: [
      {
        title,
        blocks: [
          { source: "Page 2", text, review: "Spacing" },
          { source: "Page 2", text, reviewed: true },
          { source: "Page 3", text, review: "Spacing" },
          { source: "Page 2", text: "The body continues here." },
        ],
      },
    ],
  };
  await cleanSavedHeadings(
    doc,
    async (n) => ({ h: 800, lines: [{ text, y: n === 2 ? 20 : 390 }] }),
    new Map([[1, title]]),
  );
  assert.equal(doc.layoutEdits.length, 1);
  assert.deepEqual(
    doc.chapters[0].blocks.map((b) => b.text),
    [text, text, "The body continues here."],
  );
});

test("an independently witnessed spacing repair survives unrelated OCR noise", () => {
  assert.equal(
    recoverSpacing(
      "A longer clause. Then w i l l begin elsewhere.",
      "Noise. Then will begin here.",
    ),
    "A longer clause. Then will begin elsewhere.",
  );
  assert.equal(
    recoverSpacing("Then w i l l begin.", "The will was signed."),
    null,
  );
});

import { verifiedOCRPassage } from "../browser/ocr-evidence.mjs";
test("native evidence corrects an isolated OCR glyph but preserves numbers and ambiguous wording", () => {
  const ocr = "In this passage the empriness is still noticeable today.";
  const printed = ocr.replace("empriness", "emptiness");
  assert.equal(verifiedOCRPassage(ocr, "Page 54 " + printed), printed);
  assert.equal(verifiedOCRPassage(ocr, ocr + " " + printed), null);
  assert.equal(
    verifiedOCRPassage(ocr, "In this passage the emptiness occurs elsewhere."),
    null,
  );
  assert.equal(
    verifiedOCRPassage(
      "The launch was on 15 May in that year.",
      "The launch was on 16 May in that year.",
    ),
    null,
  );
});
