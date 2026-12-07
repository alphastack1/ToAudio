import test from "node:test";
import assert from "node:assert/strict";
import {
  marginKind,
  proofread,
  repairJoins,
  supportedEdit,
} from "../browser/proofread.mjs";
import { computeBudget, withThreadFallback } from "../browser/compute.mjs";
import { score } from "../browser/pacing.mjs";

const docWith = (blocks) => ({
  title: "Archive",
  chapters: [{ title: "Archive", blocks }],
  warnings: [],
  proofread: { changes: [] },
});
const para = (text, props = {}) => ({
  text,
  source: "Page 1",
  role: "paragraph",
  ...props,
});
function reviewer(answer, seen = []) {
  return {
    async createChatCompletion(o) {
      seen.push(o.messages[0].content);
      o.onData({ choices: [{ delta: { content: JSON.stringify(answer) } }] });
    },
  };
}

test("CPU targets apply to both stages and reserve memory on smaller devices", () => {
  const device = { hardwareConcurrency: 16, deviceMemory: 32 };
  assert.deepEqual(
    [50, 75, 100].map((t) => computeBudget(t, device, true).workers),
    [2, 3, 4],
  );
  assert.equal(computeBudget(75, device, true).threads, 12);
  assert.equal(
    computeBudget(100, { ...device, deviceMemory: 4 }, true).workers,
    1,
  );
  assert.equal(computeBudget(100, device, false).threads, 1);
  assert.equal(computeBudget(undefined, { hardwareConcurrency: 4 }, true).threads, 4);
  assert.equal(computeBudget("invalid", device, true).percent, 100);
  assert.equal(computeBudget(50, { hardwareConcurrency: 4 }, true).threads, 2);
  assert.equal(computeBudget(undefined, { hardwareConcurrency: 4 }, false).threads, 1);
  assert.equal(computeBudget(undefined, { hardwareConcurrency: 16, deviceMemory: 8 }, true).workers, 4);
});

test("model startup reduces the thread pool only for resource failures", async () => {
  const attempts = [];
  const result = await withThreadFallback(8, async (n) => {
    attempts.push(n);
    if (n > 2) throw Error("Failed to create worker");
    return n;
  });
  assert.deepEqual(attempts, [8, 4, 2]);
  assert.equal(result, 2);
  for (const error of [Error("Model download failed"), new DOMException("Worker creation aborted", "AbortError")]) {
    let calls = 0;
    await assert.rejects(withThreadFallback(8, () => { calls++; throw error; }), error);
    assert.equal(calls, 1);
  }
  await assert.rejects(withThreadFallback(1, () => { throw Error("Out of memory"); }), /Out of memory/);
});

test("word repairs require local evidence and preserve names, quantities and word boundaries", () => {
  for (const [printed, proposed] of [
    ["50%", "50"],
    ["−2", "2"],
    ["$5", "5"],
  ]) {
    assert.equal(
      supportedEdit("The figure was " + printed, printed, proposed),
      false,
    );
  }
  const t = "The lunar 1s scheduled for launch.",
    corrected = "The lunar is scheduled for launch.";
  assert.equal(supportedEdit(t, "1s", "is", corrected), true);
  assert.equal(supportedEdit(t, "1s", "is", ""), false);
  assert.equal(
    supportedEdit("The year was 1969.", "1969", "1968", "The year was 1968."),
    false,
  );
  assert.equal(
    supportedEdit("We will re-sign today.", "re-sign", "resign", ""),
    false,
  );
  assert.equal(
    supportedEdit("It was nowhere in the book.", "nowhere", "now here", ""),
    false,
  );
  assert.equal(
    supportedEdit(
      "It was emplant in print.",
      "emplant",
      "implant",
      "It was emplant in print.",
    ),
    false,
  );
});

test("a damaged word crossing a paragraph break needs both printed neighbors", async () => {
  const make = () =>
    docWith([
      para("He thanked his two compan- L i . ."),
      para("ions, Michael and Edwin."),
    ]);
  const doc = make();
  await repairJoins(
    doc.chapters[0],
    doc,
    async () => "He thanked his two compan-\nions, Michael and Edwin.",
  );
  assert.equal(doc.chapters[0].blocks.length, 1);
  assert.equal(
    doc.chapters[0].blocks[0].text,
    "He thanked his two companions, Michael and Edwin.",
  );
  const ambiguous = make();
  await repairJoins(
    ambiguous.chapters[0],
    ambiguous,
    async () => "Two companions went fishing.",
  );
  assert.ok(ambiguous.chapters[0].blocks[0].review);
});

test("proofreader covers long passages through the last word and stops on an incomplete response", async () => {
  const text = "This is continuing prose. ".repeat(150) + "ENDMARK";
  const doc = docWith([para(text)]),
    seen = [];
  await proofread(
    doc,
    reviewer({ omit: [], fix: [], check: [] }, seen),
    () => {},
  );
  assert.ok(seen.length > 1);
  assert.ok(seen.some((s) => s.includes("ENDMARK")));
  assert.equal(doc.chapters[0].blocks.at(-1).text, text);
  const fail = docWith([para("This body remains available for review.")]);
  await proofread(fail, reviewer({ omit: [] }), () => {});
  assert.equal(fail.proofread.checked, 0);
  assert.ok(fail.chapters[0].blocks.at(-1).review);
});

test("a protected date or a press discussion in the prose is retained", async () => {
  const doc = docWith([
    para("FOR RELEASE: RELEASE NO: 125 PRESS CONTACT", { region: "top" }),
    para("Archive", { role: "heading" }),
    para("The press contact told me about release number 125."),
    para("6/26/69", { role: "quote", region: "bottom" }),
  ]);
  assert.equal(marginKind(doc.chapters[0].blocks[3], true), "");
  await proofread(
    doc,
    reviewer({ omit: [0, 2, 3], fix: [], check: [] }),
    () => {},
  );
  assert.deepEqual(
    doc.chapters[0].blocks.map((b) => b.text),
    [
      "Archive",
      "The press contact told me about release number 125.",
      "6/26/69",
    ],
  );
  assert.equal(
    score(doc.chapters[0]).filter((x) => x.text === "Archive").length,
    1,
  );
});

test("the printed image clears only the corroborated OCR word", async () => {
  const evidence = async () => "";
  evidence.visual = async () => "The launch is scheduled for Tuesday.";
  for (const [unknown, shouldClear] of [
    [["1s"], true],
    [["Tuesday"], false],
    [["1s", "Tuesday"], false],
  ]) {
    const doc = docWith([
      para("The launch 1s scheduled for Tuesday.", {
        review: "OCR found an uncertain word.",
        uncertainWords: unknown,
      }),
    ]);
    await proofread(
      doc,
      reviewer({ omit: [], fix: [], check: [1] }),
      () => {},
      evidence,
    );
    const passage = doc.chapters[0].blocks.at(-1);
    assert.equal(!passage.review, shouldClear);
    if (shouldClear)
      assert.equal(passage.text, "The launch is scheduled for Tuesday.");
  }
});
