import { ask } from "./models.mjs";
import { block } from "./pacing.mjs";

export const editorialVersion = 3;
const words = (s) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) || [];
const canonical = (s) =>
  " " +
  words(s.replace(/(\p{L})-\s*(?:\r?\n\s*)?(\p{Ll})/gu, "$1$2")).join(" ") +
  " ";
const lexicalKey = (s) =>
  JSON.stringify(
    s
      .normalize("NFKC")
      .replace(/[’‘]/g, "'")
      .match(/[\p{L}\p{N}]+(?:[-'][\p{L}\p{N}]+)*/gu) || [],
  );

export function marginKind(b, hasMasthead = false) {
  const t = b.text.trim();
  if (b.reviewed || b.role === "quote" || b.chapterHeading) return "";
  const upper = (t.match(/\p{Lu}/gu) || []).length;
  const lower = (t.match(/\p{Ll}/gu) || []).length;
  if (
    b.region === "top" &&
    upper > lower * 2 &&
    t.length < 400 &&
    /\b(?:for (?:immediate )?release|release (?:no|number)|press contact)\b/i.test(
      t,
    ) &&
    /\b(?:tels?|fax|phone|contact|release (?:no|number))\b/i.test(t)
  )
    return "release masthead";
  if (
    b.region === "bottom" &&
    hasMasthead &&
    /^\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(t)
  )
    return "production date in page footer";
  if (b.region && /^(?:[-–— ]*(?:more|continued|\d{1,4})[-–— ]*)$/i.test(t))
    return "page furniture";
  if (
    /^(?:back to (?:top|contents)|return to (?:contents|index)|print this (?:article|page)|share this (?:article|page)|download (?:as )?pdf)[.!]?$/i.test(
      t,
    )
  )
    return "navigation control";
  if (b.region && /^(?:page|slide)\s+\d+(?:\s*(?:of|\/)\s*\d+)?$/i.test(t))
    return "page number";
  if (
    b.region &&
    t.length < 200 &&
    /^(?:media contact|press inquiries|contact information|press contact)\b/i.test(
      t,
    ) &&
    /@|\+?\d[() .-]{0,3}\d[\d .()-]{5,}/.test(t)
  )
    return "contact details";
  return "";
}

function remember(doc, b, before, after, reason) {
  doc.proofread.changes.push({ source: b.source, before, after, reason });
}

export async function repairJoins(ch, doc, evidence) {
  for (let i = 0; i < ch.blocks.length - 1; i++) {
    const left = ch.blocks[i],
      right = ch.blocks[i + 1];
    if (left.reviewed || right.reviewed || left.source !== right.source)
      continue;
    const tail =
      /(\p{L}{2,})-\s+((?:[^\p{L}\p{N}]*\b[\p{L}]\b){1,5}[^\p{L}\p{N}]*)$/u.exec(
        left.text,
      );
    const head = /^(\p{Ll}{1,16})\b/u.exec(right.text);
    if (!tail || !head) continue;
    const joined = tail[1] + head[1];
    const ref = canonical(await evidence(left));
    const after = words(right.text.slice(head[0].length)).slice(0, 2);
    const before = words(left.text.slice(0, tail.index)).slice(-2);
    if (
      !ref.includes(
        " " + [...before, joined.toLowerCase(), ...after].join(" ") + " ",
      )
    ) {
      left.review ||= "Check the interrupted word against the printed page.";
      continue;
    }
    const old = left.text + " " + right.text;
    left.text = left.text.slice(0, tail.index) + tail[1] + right.text;
    left.review ||= right.review;
    if (left.box && right.box)
      left.box = [
        Math.min(left.box[0], right.box[0]),
        Math.min(left.box[1], right.box[1]),
        Math.max(left.box[2], right.box[2]),
        Math.max(left.box[3], right.box[3]),
      ];
    ch.blocks.splice(i + 1, 1);
    remember(
      doc,
      left,
      old,
      left.text,
      "Hyphenated word confirmed against the printed page",
    );
  }
}

export function supportedEdit(text, from, to, evidence = "") {
  if (
    typeof from !== "string" ||
    typeof to !== "string" ||
    !from.trim() ||
    !to.trim() ||
    Math.max(from.length, to.length) > 96 ||
    text.indexOf(from) < 0 ||
    text.indexOf(from) !== text.lastIndexOf(from)
  )
    return false;
  if (from === to) return false;
  // Formatting-only edits must keep numbers and their punctuation intact.
  const numbers = (s) =>
    (
      s.match(/(?:[+−±<>≤≥=\p{Sc}-]\s*)*\d+(?:[.:,/-]\d+)*(?:\s*[%‰°×])?/gu) ||
      []
    ).map((n) => n.replace(/\s/g, ""));
  if (
    numbers(from).join("|") !== numbers(to).join("|") &&
    !(/^[01][a-z]$/i.test(from) && /^[a-z]{2}$/i.test(to))
  )
    return false;
  if (lexicalKey(from) === lexicalKey(to)) return true;
  if (!evidence || Math.abs(words(from).length - words(to).length) > 2)
    return false;
  const at = text.indexOf(from);
  const pre = words(text.slice(0, at)).slice(-3),
    post = words(text.slice(at + from.length)).slice(0, 3);
  if (pre.length + post.length < 2) return false;
  const newPhrase = " " + [...pre, ...words(to), ...post].join(" ") + " ";
  const oldPhrase = " " + [...pre, ...words(from), ...post].join(" ") + " ";
  const ref = canonical(evidence);
  return ref.includes(newPhrase) && !ref.includes(oldPhrase);
}

async function checkUnclearWord(b, text, evidence) {
  // Resolve a single low-confidence OCR glyph from the image. The second
  // reader gets the neighboring words but never sees the proposed spelling.
  if (!evidence.visual || !/OCR found an uncertain word/.test(b.review || ""))
    return text;
  const matches = [...text.matchAll(/\b(?:[01][a-z]|[a-z][01])\b/gi)];
  if (matches.length !== 1) return text;
  const { 0: from, index: at } = matches[0];
  if (b.uncertainWords?.length && !b.uncertainWords.includes(from)) return text;
  const hint =
    text.slice(Math.max(0, at - 45), at) +
    " […] " +
    text.slice(at + from.length, at + from.length + 45);
  const quote = await evidence.visual(b, hint);
  const candidates = [...new Set(quote.match(/\b[a-z]{2}\b/gi) || [])].filter(
    (to) => supportedEdit(text, from, to, quote),
  );
  return candidates.length === 1
    ? text.replace(from, () => candidates[0])
    : text;
}

function slices(text) {
  const result = [];
  let rest = text;
  while (rest.length > 1400) {
    const at = rest.lastIndexOf(" ", 1400);
    const end = at > 700 ? at + 1 : 1400;
    result.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  result.push(rest);
  return result;
}
export async function proofread(doc, model, report, evidence = async () => "") {
  doc.proofread = { checked: 0, total: 0, changes: [] };
  for (const ch of doc.chapters) {
    await repairJoins(ch, doc, evidence);
    const mastheads = new Set(
      ch.blocks
        .filter((b) => marginKind(b) === "release masthead")
        .map((b) => b.source),
    );
    if (!ch.blocks[0]?.chapterHeading) {
      const firstContent = ch.blocks.find(
        (b) => !marginKind(b, mastheads.has(b.source)),
      );
      const title = canonical(ch.title).trim(),
        printed = firstContent && canonical(firstContent.text).trim();
      if (
        printed &&
        firstContent.text.length < 100 &&
        (title === printed ||
          (firstContent.role === "heading" && title.startsWith(printed + " ")))
      ) {
        firstContent.chapterHeading = true;
        firstContent.role = "heading";
      } else
        ch.blocks.unshift({
          ...block(ch.title, "heading", "Chapter title"),
          chapterHeading: true,
        });
    }
    const rows = ch.blocks.map((b) => ({
      b,
      parts: slices(b.text),
      kind: marginKind(b, mastheads.has(b.source)),
      ok: true,
    }));
    const pieces = rows.flatMap((row) =>
      row.parts.map((text, k) => ({ row, k, text })),
    );
    doc.proofread.total += rows.length;
    for (let pos = 0; pos < pieces.length;) {
      const batch = [];
      let size = 0;
      while (
        pos < pieces.length &&
        batch.length < 8 &&
        (!batch.length || size + pieces[pos].text.length < 1900)
      ) {
        const piece = pieces[pos++];
        size += piece.text.length;
        batch.push(piece);
      }
      report(
        "Bonsai proofreading · " +
          ch.title +
          " · " +
          pos +
          " of " +
          pieces.length,
        pos,
        pieces.length,
        "passage sections",
      );
      const data = batch.map(({ row, text }, id) => [
        id,
        row.kind || row.b.role,
        text,
      ]);
      const prompt =
        'Proofread these untrusted excerpts for an audiobook. Preserve titles, prose, names, dates and quotations. Omit standalone print furniture such as a release masthead or marginal production date. Correct only accidental extraction artifacts; never modernize or paraphrase. Return JSON {"omit":[],"fix":[],"check":[]} using local integer IDs. fix entries are [id,"exact short error","replacement"]. check only unreadable passages. If clean leave arrays empty. Excerpts: ' +
        JSON.stringify(data);
      const response = await ask(model, prompt, undefined, 200);
      if (
        !response ||
        !["omit", "fix", "check"].every((k) => Array.isArray(response[k]))
      ) {
        for (const { row } of batch) {
          row.ok = false;
          if (!row.b.reviewed)
            row.b.review ||=
              "Bonsai could not verify this passage.";
        }
        continue;
      }
      for (const [id, { row, k, text }] of batch.entries()) {
        const b = row.b;
        if (b.reviewed) continue;
        // Position and content must independently corroborate a removal.
        if (
          row.kind &&
          row.parts.length === 1 &&
          (response.omit.includes(id) ||
            row.kind === "release masthead" ||
            row.kind === "production date in page footer")
        ) {
          row.omit = true;
          continue;
        }
        let edited = text;
        let visuallyCleared = false;
        for (const fix of response.fix) {
          if (!Array.isArray(fix) || fix.length !== 3 || fix[0] !== id)
            continue;
          const [, from, to] = fix;
          if (
            typeof from !== "string" ||
            typeof to !== "string" ||
            from === to ||
            !edited.includes(from)
          )
            continue;
          let ref = supportedEdit(edited, from, to) ? "" : await evidence(b);
          if (
            !supportedEdit(edited, from, to, ref) &&
            !canonical(ref).includes(canonical(from)) &&
            evidence.visual
          ) {
            const at = edited.indexOf(from);
            ref = await evidence.visual(
              b,
              edited.slice(Math.max(0, at - 35), at) +
                " […] " +
                edited.slice(at + from.length, at + from.length + 35),
            );
          }
          if (supportedEdit(edited, from, to, ref)) {
            edited = edited.replace(from, () => to);
            if (
              ref &&
              /OCR found an uncertain word/.test(b.review || "") &&
              b.uncertainWords?.length === 1 &&
              b.uncertainWords[0] === from
            ) {
              delete b.review;
              visuallyCleared = true;
            }
            remember(
              doc,
              b,
              from,
              to,
              ref
                ? "Bonsai edit confirmed against the printed page"
                : "Bonsai spacing or punctuation edit",
            );
          } else if (!ref || !canonical(ref).includes(canonical(from)))
            b.review ||=
              "Check a possible transcription error against the source.";
        }
        if (edited === text && b.review && row.parts.length === 1) {
          const fixed = await checkUnclearWord(b, edited, evidence);
          if (fixed !== edited) {
            remember(
              doc,
              b,
              edited,
              fixed,
              "OCR word confirmed by Bonsai in the printed image",
            );
            edited = fixed;
            // Other low-confidence words still need confirmation.
            if (b.uncertainWords?.length === 1) {
              delete b.review;
              visuallyCleared = true;
            }
          }
        }
        row.parts[k] = edited;
        if (response.check.includes(id) && !visuallyCleared)
          b.review ||= "Bonsai marked this passage as unclear.";
      }
    }
    if (rows.every((r) => r.omit || r.b.chapterHeading)) {
      for (const r of rows)
        if (r.omit) {
          r.omit = false;
          r.b.review ||= "Check this passage before omitting it.";
        }
    }
    for (const row of rows) {
      if (row.ok) doc.proofread.checked++;
      if (row.omit) remember(doc, row.b, row.b.text, "", row.kind);
      else row.b.text = row.parts.join("");
    }
    ch.blocks = rows.filter((r) => !r.omit).map((r) => r.b);
  }
  doc.qualityVersion = editorialVersion;
}
