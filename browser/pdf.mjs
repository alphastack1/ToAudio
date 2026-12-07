import { verifiedOCRPassage } from "./ocr-evidence.mjs";
import {
  matchesTitle,
  runningTitle,
  repeatedRunningTitles,
  cleanSavedHeadings,
} from "./pdf-headings.mjs";
import { proofread } from "./proofread.mjs";
import { scanParagraphs } from "./scan.mjs";
import {
  brokenSpacing,
  verifiedSpacing,
  recoverSpacing,
  visuallyMatches,
  samplePages,
} from "./quality.mjs";
import { assets } from "./resources.mjs";
import { block, compareAnchors } from "./pacing.mjs";
import { recognize, ask } from "./models.mjs";
const preserveHyphen = new Set([
  "self",
  "well",
  "non",
  "anti",
  "pre",
  "post",
  "co",
  "ex",
  "twenty",
  "thirty",
]);
function joinLines(left, right, vocabulary) {
  const tail = left.match(/([a-z]+)([-\u00ad])$/i);
  if (tail && /^[a-z]/.test(right))
    return (
      (tail[2] === "-" &&
      (preserveHyphen.has(tail[1].toLowerCase()) ||
        vocabulary?.has(tail[1].toLowerCase()))
        ? left
        : left.slice(0, -1)) + right
    );
  return left + " " + right;
}
const key = (s) => s.toLowerCase().replace(/\s+/g, " ").trim();
function group(items, height, width) {
  const lines = [];
  const words = items
    .filter((x) => x.str?.trim())
    .map((i) => ({
      text: i.str.trim(),
      leadingSpace: /^\s/.test(i.str),
      trailingSpace: /\s$/.test(i.str),
      x: i.transform[4],
      y: height - i.transform[5],
      size: Math.abs(i.height) || 12,
      w: i.width,
    }));
  const left = words.filter((w) => w.x + w.w < 0.48 * width),
    right = words.filter((w) => w.x > 0.52 * width);
  const columns =
    left.length > 15 &&
    right.length > 15 &&
    words.filter((w) => w.x < 0.52 * width && w.x + w.w > 0.48 * width).length <
      2;
  for (const region of columns ? [left, right] : [words]) {
    let line = null;
    for (const w of region.sort((a, b) =>
      Math.abs(a.y - b.y) < 2 ? a.x - b.x : a.y - b.y,
    )) {
      if (line && Math.abs(w.y - line.y) <= Math.min(2.5, w.size * 0.22)) {
        const distance = w.x - line.right;
        const touches = distance >= -w.size * 0.12 && distance < w.size * 0.16;
        line.text +=
          (touches && !w.leadingSpace && !line.trailingSpace ? "" : " ") +
          w.text;
        line.right = w.x + w.w;
        line.trailingSpace = w.trailingSpace;
        continue;
      }
      line = {
        ...w,
        right: w.x + w.w,
        column: lines.length && columns && region === right ? 1 : 0,
      };
      lines.push(line);
    }
  }
  return lines;
}
// The drawing instructions preserve explicit spaces that layout extraction
// sometimes replaces with synthetic gaps in heavily tracked scan text layers.
function drawnText(ops, ids) {
  const runs = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const op = ops.fnArray[i];
    // A vertical text move separates lines even if neither drawn string has
    // a trailing space. Horizontal moves can occur inside an actual word.
    if (
      op === ids.nextLine ||
      ((op === ids.setLeadingMoveText || op === ids.moveText) &&
        Math.abs(ops.argsArray[i]?.[1]) > 0.01)
    ) {
      runs.push("\n");
      continue;
    }
    if (
      ops.fnArray[i] !== ids.showText &&
      ops.fnArray[i] !== ids.showSpacedText
    )
      continue;
    const glyphs = ops.argsArray[i]?.[0];
    if (!Array.isArray(glyphs)) continue;
    runs.push(
      glyphs
        .map((g) => (typeof g?.unicode === "string" ? g.unicode : ""))
        .join(""),
    );
  }
  return runs.join("");
}
async function cropLine(page, line) {
  const native = page.getViewport({ scale: 1 });
  const left = Math.max(0, line.x - 4),
    top = Math.max(0, line.y - line.size * 1.5);
  const width = Math.min(
    native.width - left,
    Math.max(line.right - line.x + 8, line.size * 4),
  );
  const height = Math.min(native.height - top, line.size * 2);
  return cropRegion(page, left, top, width, height);
}
async function cropRegion(page, left, top, width, height) {
  const scale = Math.min(
    3,
    1400 / Math.max(1, width),
    1100 / Math.max(1, height),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  await page.render({
    canvasContext: canvas.getContext("2d"),
    viewport: page.getViewport({ scale }),
    transform: [1, 0, 0, 1, -left * scale, -top * scale],
  }).promise;
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}
// OCR boxes are in rendered pixel coordinates. Ask about only the damaged
// line and accept a replacement only if every non-space character agrees.
async function repairScannedLines(image, result, model, report, page, stats) {
  let text = result.text;
  const lines = result.lines.filter(
    (line) => line.bbox && brokenSpacing(line.text),
  );
  if (!lines.length) return text;
  const bitmap = await createImageBitmap(image);
  try {
    for (const line of lines.slice(0, 3)) {
      const original = line.text.trim();
      if (!original || !text.includes(original)) continue;
      const x = Math.max(0, line.bbox.x0 - 4),
        y = Math.max(0, line.bbox.y0 - 4);
      const w = Math.min(bitmap.width, line.bbox.x1 + 4) - x;
      const h = Math.min(bitmap.height, line.bbox.y1 + 4) - y;
      if (w <= 0 || h <= 0) continue;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d").drawImage(bitmap, x, y, w, h, 0, 0, w, h);
      const crop = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      report("Bonsai checking a scanned line on page " + page);
      const answer = await ask(
        model,
        'Transcribe the printed line exactly. JSON {"text":"..."}.',
        crop,
      );
      if (typeof answer?.text !== "string") continue;
      const fixed = verifiedSpacing(original, answer.text);
      if (fixed && text.indexOf(original) === text.lastIndexOf(original)) {
        text = text.replace(original, () => fixed);
        line.text = fixed;
        line.corrected = true;
        stats.spacingRepairs++;
      }
    }
    return text;
  } finally {
    bitmap.close();
  }
}
function raster(page, maxWidth = 1150) {
  return (async () => {
    const native = page.getViewport({ scale: 1 }),
      viewport = page.getViewport({
        scale: Math.min(2, maxWidth / Math.max(native.width, native.height)),
      });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext("2d"), viewport })
      .promise;
    return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  })();
}
async function resolvePDFPassages(doc, model, evidence) {
  for (const chapter of doc.chapters) {
    for (const b of chapter.blocks) {
      if (b.reviewed) continue;
      if (!brokenSpacing(b.text)) {
        if (/OCR found an uncertain word/i.test(b.review || "")) {
          const fixed = verifiedOCRPassage(b.text, await evidence.native(b));
          if (fixed !== null) {
            if (fixed !== b.text)
              (doc.layoutEdits ||= []).push({
                source: b.source,
                before: b.text,
                after: fixed,
                reason: "OCR spelling confirmed against the PDF text layer",
              });
            b.text = fixed;
            delete b.review;
            continue;
          }
        }
        // An exact independent reading can clear a wording concern, but cannot
        // validate the order of columns, a failed model run, or a damaged join.
        if (
          b.review &&
          /possible transcription error|marked this passage as unclear/i.test(
            b.review,
          ) &&
          b.text.trim().split(/\s+/u).length >= 4
        ) {
          const normalize = (text) =>
            " " + text.normalize("NFKC").replace(/\s+/gu, " ").trim() + " ";
          const quote = normalize(b.text);
          let confirmed = normalize(await evidence(b)).includes(quote);
          if (!confirmed && model && b.text.length <= 350)
            confirmed = normalize(await evidence.visual(b, b.text)).includes(
              quote,
            );
          if (confirmed) delete b.review;
        }
        continue;
      }
      let fixed = recoverSpacing(b.text, await evidence(b));
      if (!fixed && model && b.text.length <= 900)
        fixed = recoverSpacing(b.text, await evidence.visual(b, b.text));
      if (fixed) {
        (doc.layoutEdits ||= []).push({
          source: b.source,
          before: b.text,
          after: fixed,
          reason: "Word spacing confirmed against the printed page",
        });
        b.text = fixed;
        if (/word spacing/i.test(b.review || "")) delete b.review;
      } else b.review ||= "The printed word spacing is uncertain.";
    }
  }
}
export async function readPDF(file, options) {
  const { report, model, notes } = options;
  const pdfjs = await import(assets.pdf);
  pdfjs.GlobalWorkerOptions.workerSrc = assets.pdfWorker;
  const pdf = await pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    isEvalSupported: false,
    useSystemFonts: true,
  }).promise;
  const doc = options.existing || {
    title: file.name.replace(/\.pdf$/i, ""),
    chapters: [],
    warnings: [],
    audit: [],
  };
  const printed = new Map();
  const pageEvidence = async (b) => {
    const n = Number(/^Page (\d+)$/.exec(b.source)?.[1]);
    if (!n) return "";
    if (!printed.has(n)) {
      report("Checking printed wording on page " + n);
      const pg = await pdf.getPage(n);
      try {
        const recognized = await recognize(
          await raster(pg, 1700),
          report,
          true,
        );
        const substantiveLines = recognized.lines.filter((l) =>
          l.words?.some((w) => w.confidence >= 65 && /\p{L}{3}/u.test(w.text)),
        );
        printed.set(
          n,
          [
            scanParagraphs(recognized, b.source)
              .map((x) => x.text)
              .join(" "),
            substantiveLines.map((l) => l.text.trim()).join("\n"),
            recognized.text,
          ].join("\n"),
        );
        doc.pdfStats.visualOCR++;
      } catch (error) {
        if (error.name === "AbortError") throw error;
        printed.set(n, "");
      } finally {
        pg.cleanup();
      }
    }
    return printed.get(n);
  };
  const layouts = new Map();
  async function pageLines(n) {
    if (!layouts.has(n)) {
      const pg = await pdf.getPage(n);
      try {
        const v = pg.getViewport({ scale: 1 });
        layouts.set(n, {
          h: v.height,
          lines: group((await pg.getTextContent()).items, v.height, v.width),
        });
      } finally {
        pg.cleanup();
      }
    }
    return layouts.get(n);
  }
  pageEvidence.native = async (b) => {
    const n = Number(/^Page (\d+)$/.exec(b.source)?.[1]);
    if (!n) return "";
    const { lines } = await pageLines(n);
    return lines.reduce(
      (text, l) => (text ? joinLines(text, l.text) : l.text),
      "",
    );
  };
  const visualChecks = new Map();
  pageEvidence.visual = async (b, context) => {
    const n = Number(/^Page (\d+)$/.exec(b.source)?.[1]);
    if (!n || (visualChecks.get(n) || 0) >= 2) return "";
    visualChecks.set(n, (visualChecks.get(n) || 0) + 1);
    const pg = await pdf.getPage(n);
    try {
      report("Bonsai inspecting printed passage · " + b.source);
      const v = pg.getViewport({ scale: 1 });
      const [x, y, r, bottom] = b.box || [0, 0, v.width, v.height];
      const image = await cropRegion(
        pg,
        Math.max(0, x - 5),
        Math.max(0, y - 4),
        Math.min(v.width, r + 5) - Math.max(0, x - 5),
        Math.min(v.height, bottom + 4) - Math.max(0, y - 4),
      );
      const result = await ask(
        model,
        'Read the printed image independently. Quote the exact printed words around this location, including their immediate neighbors. If unreadable return an empty quote. JSON {"quote":"..."}. Location: ' +
          JSON.stringify(context.slice(0, 180)),
        image,
        120,
      );
      return typeof result?.quote === "string" ? result.quote : "";
    } finally {
      pg.cleanup();
    }
  };
  try {
    const meta = await pdf.getMetadata().catch(() => ({}));
    if (!options.existing) doc.title = meta.info?.Title || doc.title;
    const marks = new Map(),
      pages = [],
      repeats = new Map();
    async function outlines(entries) {
      for (const e of entries || []) {
        const d =
          typeof e.dest === "string"
            ? await pdf.getDestination(e.dest)
            : e.dest;
        if (d?.length) {
          const n = Number.isInteger(d[0])
            ? d[0] + 1
            : 1 + (await pdf.getPageIndex(d[0]));
          if (!marks.has(n)) marks.set(n, e.title);
        }
        await outlines(e.items);
      }
    }
    await outlines(await pdf.getOutline());
    if (options.existing) {
      doc.pdfStats ||= {
        pages: pdf.numPages,
        ocr: 0,
        visualSamples: 0,
        visualOCR: 0,
        bonsaiPages: 0,
        spacingRepairs: 0,
      };
      await cleanSavedHeadings(doc, pageLines, marks);
      if (!options.layoutOnly)
        await proofread(doc, model, report, pageEvidence);
      await resolvePDFPassages(doc, model, pageEvidence);
      return doc;
    }
    for (let n = 1; n <= pdf.numPages; n++) {
      report(
        "Extracting page " + n + " of " + pdf.numPages,
        n,
        pdf.numPages,
        "pages",
      );
      const pg = await pdf.getPage(n),
        v = pg.getViewport({ scale: 1 });
      const lines = group((await pg.getTextContent()).items, v.height, v.width);
      const edges = new Set(
        lines
          .filter((l) => l.y < v.height * 0.14 || l.y > v.height * 0.89)
          .map((l) => key(l.text)),
      );
      for (const s of edges) repeats.set(s, (repeats.get(s) || 0) + 1);
      pages.push({ n, lines, h: v.height });
      pg.cleanup();
    }
    const runningTitles = repeatedRunningTitles(pages);
    let ch = { title: doc.title, blocks: [] },
      skip = false;
    doc.chapters.push(ch);
    const bodies = [];
    doc.pdfStats = {
      pages: pdf.numPages,
      ocr: 0,
      visualSamples: 0,
      visualOCR: 0,
      bonsaiPages: 0,
      spacingRepairs: 0,
    };
    for (const { n, h, lines } of pages) {
      const mark = marks.get(n);
      if (mark) {
        skip =
          /^(table of contents|contents|copyright|index)$/i.test(mark) ||
          (!notes && /^(notes|endnotes|references|bibliography)$/i.test(mark));
        if (!skip) {
          ch = { title: mark, blocks: [] };
          doc.chapters.push(ch);
        }
      }
      if (skip) continue;
      const source = "Page " + n;
      const removed = new Set();
      const keepLine = (l) => {
        if (
          (l.y < h * 0.14 || l.y > h * 0.89) &&
          /^[-–—]\s*\d{1,4}\s*[-–—]$/.test(l.text.trim())
        )
          return false;
        const atEdge = l.y < h * 0.14 || l.y > h * 0.89;
        const header = runningTitle(
          l.text,
          [ch.title, doc.title, ...runningTitles],
          atEdge,
          !!mark,
        );
        const duplicate = mark && l.y < h * 0.45 && matchesTitle(l.text, mark);
        if (header || duplicate) {
          if (!removed.has(l.text)) {
            removed.add(l.text);
            (doc.layoutEdits ||= []).push({
              source,
              before: l.text,
              after: "",
              reason: header
                ? "Running title and page number"
                : "Chapter title already supplied by the PDF outline",
            });
          }
          return false;
        }
        if (key(l.text) === key(mark || "") || key(l.text) === key(doc.title))
          return false;
        return !(
          (l.y < h * 0.14 || l.y > h * 0.89) &&
          ((repeats.get(key(l.text)) || 0) >= 3 || /^[\divxlc]+$/i.test(l.text))
        );
      };
      let body = lines.filter(keepLine);
      let ops;
      if (body.some((line) => brokenSpacing(line.text))) {
        const page = await pdf.getPage(n);
        ops = await page.getOperatorList();
        const evidence = drawnText(ops, pdfjs.OPS);
        const longLines = body.filter(
          (l) => l.text.replace(/\s/g, "").length > 30,
        );
        if (longLines.length >= 5 && !body.some((l) => l.column)) {
          const starts = longLines.map((l) => l.x).sort((a, b) => a - b);
          const margin = starts[Math.floor(starts.length * 0.45)];
          const v = page.getViewport({ scale: 1 });
          const items = (await page.getTextContent()).items.filter((item) => {
            if (!/^[|!.,:;\x60\u0027Il]*$/.test((item.str || "").trim()))
              return true;
            return (
              item.transform[4] + item.width >=
              margin - 2.5 * (item.height || 12)
            );
          });
          body = group(items, v.height, v.width).filter(
            (l) => keepLine(l) && /[\p{L}\p{N}]/u.test(l.text),
          );
        }
        for (const line of body) {
          if (brokenSpacing(line.text)) {
            const fixed = verifiedSpacing(line.text, evidence);
            if (fixed) {
              line.text = fixed;
              doc.pdfStats.spacingRepairs++;
            }
          }
        }
        page.cleanup();
      }
      for (const line of body)
        line.text = line.text
          .replace(/(?:^|\s)-\s*more\s*-(?=\s|$)/gi, " ")
          .trim();
      body = body.filter((line) => line.text);
      const tokens = body.flatMap((l) => l.text.split(/\s+/));
      const fragmented =
        tokens.length > 45 &&
        tokens.filter((t) => /^[a-z]$/i.test(t) && !/^a$|^i$/i.test(t)).length >
          tokens.length * 0.18;
      const risky = body.filter((line) => brokenSpacing(line.text));
      if (
        !body.length ||
        lines.length < 2 ||
        risky.length ||
        fragmented ||
        lines.some((l) => (l.text.match(/�|\(cid:/g) || []).length >= 3)
      ) {
        const cover =
          n === 1 &&
          marks.size &&
          pages[1]?.lines.some((l) => key(l.text).includes(key(doc.title)));
        if (cover) continue;
        const pg = await pdf.getPage(n);
        ops ??= await pg.getOperatorList();
        const hasImage = ops.fnArray.some((x) =>
          [
            pdfjs.OPS.paintImageXObject,
            pdfjs.OPS.paintInlineImageXObject,
            pdfjs.OPS.constructPath,
          ].includes(x),
        );
        if (hasImage || risky.length || fragmented) {
          const image = await raster(pg, 1700);
          doc.pdfStats.ocr++;
          report("Reading image on page " + n);
          const recognized = await recognize(image, report, true);
          let text = recognized.text;
          if (text && body.length > 1 && risky.length) {
            for (const line of risky) {
              const repaired = verifiedSpacing(line.text, text);
              if (repaired) {
                line.text = repaired;
                doc.pdfStats.spacingRepairs++;
              }
            }
            if (model)
              for (const line of risky
                .filter((l) => brokenSpacing(l.text))
                .slice(0, 3)) {
                report("Bonsai checking a line on page " + n);
                const quote = await ask(
                  model,
                  'Transcribe only the printed line in this crop, preserving spelling and punctuation. Return JSON {"text":"..."}',
                  await cropLine(pg, line),
                );
                if (typeof quote?.text === "string") {
                  const fixed = verifiedSpacing(line.text, quote.text);
                  if (fixed) {
                    line.text = fixed;
                    doc.pdfStats.spacingRepairs++;
                  }
                }
              }
          }
          // Reconstruct from the image when the whole text layer is damaged.
          // Preserve clean paragraphs and their physical gaps on mixed pages.
          if (
            text &&
            (fragmented || lines.length < 2 || !body.length || !risky.length)
          ) {
            if (model && brokenSpacing(text))
              text = await repairScannedLines(
                image,
                recognized,
                model,
                report,
                n,
                doc.pdfStats,
              );
            const paragraphs = scanParagraphs({ ...recognized, text }, source);
            ch.blocks.push(...paragraphs);
            bodies.push({ n, text, complex: true, fromOCR: true });
            pg.cleanup();
            continue;
          }
          if (!text)
            doc.warnings.push(
              source +
                " has an illustration or unreadable region. Check against the original.",
            );
        }
        pg.cleanup();
      }
      // Learn the baseline spacing from consecutive lines of body text.
      const steps = [];
      for (let i = 1; i < body.length; i++) {
        const a = body[i - 1],
          b = body[i];
        if (
          a.column !== b.column ||
          Math.min(a.text.length, b.text.length) < 20
        )
          continue;
        const step = (b.y - a.y) / Math.max(6, b.size);
        if (step >= 0.7 && step <= 4) steps.push(step);
      }
      steps.sort((a, b) => a - b);
      const spacing =
        steps.length >= 4
          ? Math.max(1, steps[Math.floor(steps.length * 0.4)])
          : 1;
      const vocabulary = new Set(
        body.flatMap(
          (l) =>
            l.text.toLowerCase().match(/(?<![a-z-])[a-z]+(?![a-z-])/g) || [],
        ),
      );
      let prev = null,
        paragraph = null;
      const capLine = (l) =>
        l.text.length > 10 && /^[^a-z]*[A-Z]{2}[^a-z]*$/.test(l.text);
      const inscriptionLines = new Set();
      for (const [i, line] of body.entries()) {
        if (
          i > 0 &&
          capLine(line) &&
          (inscriptionLines.has(body[i - 1]) || /:\s*$/.test(body[i - 1].text))
        )
          inscriptionLines.add(line);
      }
      for (const l of body) {
        const inscription = inscriptionLines.has(l);
        const gap = prev ? (l.y - prev.y) / (Math.max(6, l.size) * spacing) : 0;
        if (
          !paragraph ||
          gap > 1.6 ||
          inscription ||
          (prev && inscriptionLines.has(prev)) ||
          prev.column !== l.column ||
          (l.x - prev.x > 6 && /[.!?]["”]?$/.test(prev.text))
        ) {
          paragraph = block(
            l.text,
            inscription ? "quote" : "paragraph",
            source,
            gap > 2.5 ? 1 : gap > 1.8 ? 0.62 : 0,
          );
          paragraph.region =
            l.y < h * 0.22 ? "top" : l.y > h * 0.88 ? "bottom" : "";
          if (
            !inscription &&
            l.text.length < 70 &&
            /^[A-Z\d][A-Z\d \u2013\u2014-]+$/.test(l.text) &&
            gap > 2.5
          )
            paragraph.role = "heading";
          ch.blocks.push(paragraph);
        } else paragraph.text = joinLines(paragraph.text, l.text, vocabulary);
        const box = (paragraph.box ||= [
          l.x,
          l.y - l.size * 1.4,
          l.right,
          l.y + l.size * 0.6,
        ]);
        box[0] = Math.min(box[0], l.x);
        box[1] = Math.min(box[1], l.y - l.size * 1.4);
        box[2] = Math.max(box[2], l.right);
        box[3] = Math.max(box[3], l.y + l.size * 0.6);
        prev = l;
      }
      if (body.length)
        bodies.push({
          n,
          text: body.map((l) => l.text).join(" "),
          complex: body.some((l) => l.column) || ch.blocks.at(-1)?.gap >= 0.8,
        });
    }
    doc.chapters = doc.chapters.filter((c) => c.blocks.length);
    const firstMark = [...marks.entries()].sort((a, b) => a[0] - b[0])[0]?.[1];
    if (
      doc.chapters.length > 1 &&
      doc.chapters[0].title === doc.title &&
      /contents/i.test(firstMark || "") &&
      /copyright|university press|library of congress/i.test(
        doc.chapters[0].blocks.map((b) => b.text).join(" "),
      )
    )
      doc.chapters.shift();
    if (model && bodies.length) {
      const sample = samplePages(bodies);
      doc.pdfStats.visualSamples = sample.length;
      for (const b of sample) {
        report(
          "Checking rendered page " +
            b.n +
            " · " +
            (doc.audit.length + 1) +
            " of " +
            sample.length,
          doc.audit.length,
          sample.length,
          "pages",
        );
        const pg = await pdf.getPage(b.n);
        const script = doc.chapters
          .flatMap((c) => c.blocks)
          .filter((x) => x.source === "Page " + b.n)
          .map((x) => x.text)
          .join(" ");
        let ok = false;
        let method = "ocr";
        if (!b.fromOCR) {
          report("Comparing printed words on page " + b.n);
          try {
            const reading = await pageEvidence({ source: "Page " + b.n });
            ok = visuallyMatches(script, reading);
          } catch (error) {
            if (error.name === "AbortError") throw error;
          }
        }
        if (!ok) {
          method = "bonsai";
          doc.pdfStats.bonsaiPages++;
          report("Bonsai checking reading order on page " + b.n);
          const evidence = await ask(
            model,
            'Independently read this page. Ignore furniture. Return JSON {"first":"four to seven exact words near the start of the main prose","last":"four to seven exact words near the end"}.',
            await raster(pg),
          );
          ok = compareAnchors(script, evidence);
          if (
            !ok &&
            typeof evidence?.first === "string" &&
            typeof evidence?.last === "string"
          ) {
            const first = doc.chapters
              .flatMap((c) => c.blocks)
              .find((block) => block.source === "Page " + b.n);
            if (first)
              first.review ||=
                "Compare this page’s words and reading order with the original.";
          }
        }
        doc.audit.push({ page: b.n, ok, method });
        if (!ok)
          doc.warnings.push(
            "Page " + b.n + " needs a reading-order or text check.",
          );
        pg.cleanup();
      }
    }
    if (model) await proofread(doc, model, report, pageEvidence);
    await resolvePDFPassages(doc, model, pageEvidence);
    return doc;
  } finally {
    await pdf.destroy();
  }
}
