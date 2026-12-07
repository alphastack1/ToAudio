import { proofread, editorialVersion } from "./proofread.mjs";
import { scanParagraphs } from "./scan.mjs";
import { brokenSpacing, verifiedSpacing } from "./quality.mjs";
import { block, applyCues, cueCandidates } from "./pacing.mjs";
import {
  parseArticle,
  fetchArticle,
  isPromotionCandidate,
} from "./articles.mjs";
import { readPDF } from "./pdf.mjs";
import { readOffice } from "./office.mjs";
import { ask, recognize, bonsaiReader, releaseVision } from "./models.mjs";
export function readText(text, title, markdown = false) {
  const doc = { title, chapters: [], warnings: [] };
  let ch = { title, blocks: [] };
  doc.chapters.push(ch);
  let gap = 0;
  for (const part of text
    .replace(/\r\n?/g, "\n")
    .split(/(\n[ \t]*\n(?:[ \t]*\n)*)/)) {
    if (!part.trim()) {
      gap = (part.match(/\n/g) || []).length >= 3 ? 0.95 : 0.32;
      continue;
    }
    for (const section of part.split(/(?=^#{1,3}\s)/m)) {
      let t = section.trim();
      if (markdown && /^#{1,3}\s/.test(t)) {
        const [head, ...rest] = t.split("\n");
        ch = { title: head.replace(/^#+\s*/, ""), blocks: [] };
        doc.chapters.push(ch);
        t = rest.join(" ").trim();
      }
      if (t)
        ch.blocks.push(
          block(
            t.replace(/\s+/g, " "),
            /^["“]/.test(t) ? "quote" : "paragraph",
            "Text",
            gap,
          ),
        );
      gap = 0;
    }
  }
  doc.chapters = doc.chapters.filter((c) => c.blocks.length);
  return doc;
}
export async function importSource(source, settings, report) {
  const ext =
    typeof source === "string"
      ? "url"
      : source.name.split(".").pop().toLowerCase();
  if (ext === "ppt")
    throw Error(
      "The browser reads PPTX. Save this legacy PPT as PPTX or PDF and drop it here.",
    );
  const warnings = [];
  report.note = (message) => {
    if (!warnings.includes(message)) warnings.push(message);
  };
  const model = settings.ai ? bonsaiReader(report, settings.cpuBudget) : null;
  let doc, imageEvidence;
  try {
    const options = { model, report, notes: settings.notes };
    if (ext === "url") doc = await fetchArticle(source);
    else if (ext === "pdf") doc = await readPDF(source, options);
    else if (["pptx", "docx", "epub"].includes(ext))
      doc = await readOffice(source, options);
    else if (["html", "htm"].includes(ext))
      doc = parseArticle(await source.text(), source.name);
    else if (["txt", "md"].includes(ext))
      doc = readText(
        await source.text(),
        source.name.replace(/\.[^.]+$/, ""),
        ext === "md",
      );
    else if (["png", "jpg", "jpeg"].includes(ext)) {
      report("Recognizing page image");
      const recognized = await recognize(source, report, true);
      const blocks = scanParagraphs(recognized, "Image");
      imageEvidence = async () => recognized.text;
      if (model)
        imageEvidence.visual = async (b, hint) => {
          report("Bonsai checking the printed image");
          const res = await ask(
            model,
            'Quote the exact printed words at the indicated location, including three words on either side. Return JSON {"quote":"..."}. Location: ' +
              JSON.stringify(hint),
            source,
            120,
          );
          return typeof res?.quote === "string" ? res.quote : "";
        };
      const t = blocks.map((b) => b.text).join(" ");
      doc = {
        title: source.name,
        chapters: blocks.length ? [{ title: source.name, blocks }] : [],
        warnings: [],
      };
      if (model) {
        const evidence = await ask(
          model,
          "Quote the first and last 4–7 visible words in reading order. Return JSON with string keys first and last.",
          source,
        );
        const { compareAnchors } = await import("./pacing.mjs");
        const ok = compareAnchors(t, evidence);
        doc.audit = [{ page: 1, ok }];
        if (!ok)
          warnings.push(
            "The visual check could not confirm both anchors in the OCR text.",
          );
      }
    } else
      throw Error(
        "Choose a PDF, PPTX, EPUB, DOCX, HTML, text file or page image.",
      );
    if (!doc.chapters.length) throw Error("No readable content was found.");
    for (const ch of doc.chapters) {
      for (const b of ch.blocks) {
        if (!brokenSpacing(b.text)) continue;
        let fixed = null;
        if (ext !== "pdf" && model && b.text.length <= 900) {
          report("Bonsai checking word spacing · " + b.source);
          const proposed = await ask(
            model,
            'Repair only word spacing in this quoted passage. Copy every other character exactly, including punctuation and case. Return JSON {"text":"corrected passage"}. If uncertain return an empty string. Passage: ' +
              JSON.stringify(b.text),
          );
          if (typeof proposed?.text === "string")
            fixed = verifiedSpacing(b.text, proposed.text);
        }
        if (fixed) b.text = fixed;
        else b.review ||= "Check word spacing against the source.";
      }
    }
    if (model && ext !== "pdf")
      await proofread(doc, model, report, imageEvidence);
    for (const [i, ch] of doc.chapters.entries()) {
      if (model && doc.article) {
        const ids = ch.blocks
            .map((b, j) => (isPromotionCandidate(b.text) ? j : -1))
            .filter((j) => j !== -1),
          removed = new Set();
        for (let pos = 0; pos < ids.length; pos += 12) {
          const group = ids.slice(pos, pos + 12);
          const result = await ask(
            model,
            'Select only standalone subscription or sales messages to omit. Preserve editorial discussion. Return JSON {"omit":[integer ids]}. Quoted data: ' +
              JSON.stringify(group.map((id) => [id, ch.blocks[id].text])),
          );
          for (const id of Array.isArray(result?.omit) ? result.omit : [])
            if (group.includes(id)) removed.add(id);
        }
        ch.blocks = ch.blocks.filter((_, j) => !removed.has(j));
      }
      const candidates = model ? cueCandidates(ch.blocks) : [];
      for (let j = 0; j < candidates.length; j += 6) {
        const group = candidates.slice(j, j + 6);
        report(
          "Directing chapter " +
            (i + 1) +
            " of " +
            doc.chapters.length +
            " · cue batch " +
            (Math.floor(j / 6) + 1) +
            " of " +
            Math.ceil(candidates.length / 6),
          j,
          candidates.length,
          "candidate passages",
        );
        const cues = await ask(
          model,
          'Choose up to two delivery cues. Tags: reflective, emphasis, quotation, enumeration. JSON {"cues":[{"id":0,"delivery":"reflective"}]}. Passages: ' +
            JSON.stringify(group.map((b, k) => [k, b.text.slice(0, 120)])),
        );
        if (
          !Array.isArray(cues?.cues) &&
          !warnings.includes(
            "Some narration cues could not be confirmed. Default pacing was used for those passages.",
          )
        ) {
          warnings.push(
            "Some narration cues could not be confirmed. Default pacing was used for those passages.",
          );
        }
        applyCues(group, cues);
      }
    }
    doc.layoutVersion = layoutVersion;
    doc.qualityVersion = model ? editorialVersion : 2;
    doc.warnings.push(...warnings);
    return doc;
  } finally {
    await releaseVision();
  }
}

export async function proofreadSaved(doc, source, settings, report) {
  const model = bonsaiReader(report, settings.cpuBudget);
  try {
    if (source?.name?.toLowerCase().endsWith(".pdf")) {
      await readPDF(source, { model, report, existing: doc });
      doc.layoutVersion = layoutVersion;
      return doc;
    }
    await proofread(doc, model, report);
    return doc;
  } finally {
    await releaseVision();
  }
}

export const layoutVersion = 1;

export async function repairSavedPDF(doc, source, settings, report) {
  if (!source?.name?.toLowerCase().endsWith(".pdf")) return;
  const model = settings.ai ? bonsaiReader(report, settings.cpuBudget) : null;
  try {
    await readPDF(source, { existing: doc, layoutOnly: true, model, report });
  } finally {
    await releaseVision();
  }
}
