import test from "node:test";
import assert from "node:assert/strict";
import {
  brokenSpacing,
  verifiedSpacing,
  visuallyMatches,
  samplePages,
} from "../browser/quality.mjs";
import { score, cueCandidates } from "../browser/pacing.mjs";

test("the Apollo line uses the PDF's own word boundaries", () => {
  const text =
    "The United S t a t e s w i l l launch a three-man s p a c e c r a f t";
  const correct = "The United States will launch a three-man spacecraft";
  assert.ok(brokenSpacing(text));
  assert.equal(
    verifiedSpacing(text, "APOLLO 11 " + correct + " toward the Moon"),
    correct,
  );
  assert.equal(brokenSpacing("Neil A. Armstrong, Edwin E. Aldrin, Jr."), false);
});
test("an ambiguous spacing or changed digit must be reviewed", () => {
  assert.equal(verifiedSpacing("n o w h e r e", "nowhere now here"), null);
  assert.equal(
    verifiedSpacing("Room s e v e n, 1969", "Room seven, 1968"),
    null,
  );
  assert.equal(verifiedSpacing("Room s e v e n", ""), null);
});
test("the image comparison checks distributed anchors in order", () => {
  const halves = Array.from({ length: 2 }, (_, i) =>
    Array.from({ length: 36 }, (_, j) => "word" + (36 * i + j)).join(" "),
  );
  const script = halves.join(" ");
  assert.equal(visuallyMatches(script, "header " + script + " footer"), true);
  assert.equal(visuallyMatches(script, [...halves].reverse().join(" ")), false);
  assert.equal(visuallyMatches(script, halves[0]), false);
  assert.equal(visuallyMatches("ABC", "ABC"), false);
});
test("visual sampling stays bounded on a 100-page document", () => {
  const pages = Array.from({ length: 100 }, (_, i) => ({
    n: i + 1,
    complex: i === 16,
  }));
  assert.equal(samplePages(pages.slice(0, 2)).length, 1);
  assert.equal(samplePages(pages).length, 4);
  assert.ok(samplePages(pages).includes(pages[16]));
});
test("a repaired chapter heading is spoken once", () => {
  const segments = score({
    title: "Launch",
    blocks: [
      {
        chapterHeading: true,
        role: "heading",
        text: "Launch",
        delivery: "neutral",
      },
      { text: "The crew board." },
    ],
  });
  assert.deepEqual(
    segments.map((s) => s.text),
    ["Launch", "The crew board."],
  );
});

test("cue batching bounds LLM work on a long chapter and retains section variety", () => {
  const blocks = Array.from({ length: 400 }, (_, i) => ({
    text: "This paragraph describes the launch and the crew. " + i,
    role: "paragraph",
    gap: 0.32,
  }));
  const chosen = cueCandidates(blocks);
  assert.equal(chosen.length, 12);
  assert.ok(blocks.indexOf(chosen.at(-1)) > 360);
});

test("a scan border is excluded and an uncertain letter/digit goes to review", async () => {
  const { scanParagraphs } = await import("../browser/scan.mjs");
  const word = (text, confidence, x0, x1) => ({
    text,
    confidence,
    bbox: { x0, x1, y0: 80, y1: 94 },
  });
  const words = [
    word("Apollo", 95, 100, 151),
    word("11", 96, 160, 171),
    word("1s", 79, 185, 202),
    word("scheduled.", 96, 216, 290),
    word("|", 52, 740, 742),
  ];
  const line = { text: "Apollo 11 1s scheduled. |", confidence: 92, words };
  const [paragraph] = scanParagraphs(
    { text: line.text, lines: [line] },
    "Page 1",
  );
  assert.equal(paragraph.text, "Apollo 11 1s scheduled.");
  assert.ok(paragraph.review);
});

test("two speech workers need room for eight compute threads", async () => {
  const { canUseTwoWorkers } = await import("../browser/narration.mjs");
  assert.equal(canUseTwoWorkers(16, 8, true), true);
  assert.equal(canUseTwoWorkers(8, 8, true), false);
  assert.equal(canUseTwoWorkers(16, 4, true), false);
  assert.equal(canUseTwoWorkers(16, undefined, true), false);
  assert.equal(canUseTwoWorkers(16, 8, false), false);
});

test("short epigraphs can use the full printed wording with one OCR bar for a native I", () => {
  assert.equal(
    visuallyMatches(
      "I LIVE FROM WHAT OTHERS DON'T KNOW ABOUT ME.",
      "| LIVE FROM WHAT OTHERS DON'T KNOW ABOUT ME",
    ),
    true,
  );
  assert.equal(
    visuallyMatches(
      "I LIVE FROM WHAT OTHERS DON'T KNOW ABOUT ME.",
      "| LIVE FROM WHAT OTHERS DO KNOW ABOUT ME",
    ),
    false,
  );
});

test("an OCR bar inside a word is not a pronoun", () => {
  assert.equal(visuallyMatches("They think I know this.", "They think|know this."), false);
});
