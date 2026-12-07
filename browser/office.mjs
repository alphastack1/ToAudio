import { assets } from "./resources.mjs";
import { block } from "./pacing.mjs";

import { describeSlidePictures, slideImageText } from "./slide-images.mjs";
import { recognize } from "./models.mjs";
const rns =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const all = (root, name) => [...root.getElementsByTagNameNS("*", name)];
const first = (r, k) => all(r, k)[0];
function path(base, relative) {
  return decodeURIComponent(
    new URL(relative, "https://office.invalid/" + base).pathname.slice(1),
  );
}
// Presentation authors sometimes leave animation labels on the pasteboard.
// Group children use group-local coordinates; keep uncertain transformations.
function outsideSlide(shape, size) {
  if (!size) return false;
  const xfrm = first(shape, "xfrm");
  function pair(xf, name, x, y) {
    const node = xf && first(xf, name);
    return node && [Number(node.getAttribute(x)), Number(node.getAttribute(y))];
  }
  function rotated(xf) {
    return (
      xf &&
      ["rot", "flipH", "flipV"].some(
        (k) =>
          xf.hasAttribute(k) && !["0", "false"].includes(xf.getAttribute(k)),
      )
    );
  }
  const origin = pair(xfrm, "off", "x", "y");
  const extent = pair(xfrm, "ext", "cx", "cy");
  if (!origin || !extent || rotated(xfrm)) return false;
  let [x, y] = origin,
    [w, h] = extent;
  for (
    let g = shape.parentElement;
    g && g.localName !== "spTree";
    g = g.parentElement
  ) {
    if (g.localName !== "grpSp") continue;
    const props = first(g, "grpSpPr");
    if (!props) return false;
    const xf = first(props, "xfrm");
    if (rotated(xf)) return false;
    const o = pair(xf, "off", "x", "y"),
      e = pair(xf, "ext", "cx", "cy");
    const co = pair(xf, "chOff", "x", "y"),
      ce = pair(xf, "chExt", "cx", "cy");
    if (!o || !e || !co || !ce || !ce[0] || !ce[1]) return false;
    const sx = e[0] / ce[0],
      sy = e[1] / ce[1];
    x = o[0] + (x - co[0]) * sx;
    y = o[1] + (y - co[1]) * sy;
    w *= sx;
    h *= sy;
  }
  return (
    x >= Number(size.getAttribute("cx")) ||
    y >= Number(size.getAttribute("cy")) ||
    x + w <= 0 ||
    y + h <= 0
  );
}
export async function readOffice(file, { report, model }) {
  const { unzipSync } = await import(assets.zip);
  let size = 0,
    entries = 0;
  const files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
    filter: (e) => {
      if (
        ++entries > 16000 ||
        e.originalSize > 80000000 ||
        (size += e.originalSize) > 600000000
      )
        throw Error("Expanded document is too large.");
      return /\.(xml|rels|opf|html?|xhtml|png|jpe?g|webp)$/i.test(e.name);
    },
  });
  const decoder = new TextDecoder();
  function xml(name) {
    if (!files[name]) throw Error("Missing document part " + name);
    const doc = new DOMParser().parseFromString(
      decoder.decode(files[name]),
      "application/xml",
    );
    if (doc.querySelector("parsererror"))
      throw Error("Invalid document XML in " + name);
    return doc;
  }
  function rels(name) {
    const parts = name.split("/"),
      leaf = parts.pop(),
      p = [...parts, "_rels", leaf + ".rels"].join("/");
    return new Map(
      files[p]
        ? all(xml(p), "Relationship")
            .filter((r) => r.getAttribute("TargetMode") !== "External")
            .map((r) => [
              r.getAttribute("Id"),
              {
                file: path(name, r.getAttribute("Target")),
                type: r.getAttribute("Type").split("/").pop(),
              },
            ])
        : [],
    );
  }
  const doc = {
    title: file.name.replace(/\.[^.]+$/, ""),
    chapters: [],
    warnings: [],
  };
  if (files["docProps/core.xml"])
    doc.title =
      first(xml("docProps/core.xml"), "title")?.textContent || doc.title;
  if (files["word/document.xml"]) {
    let ch = { title: doc.title, blocks: [] };
    doc.chapters.push(ch);
    all(xml("word/document.xml"), "p").forEach((p, i) => {
      const text = all(p, "t")
        .map((t) => t.textContent)
        .join("")
        .trim();
      if (!text) return;
      const style = first(p, "pStyle")?.getAttribute("w:val") || "";
      if (/^(heading1|title)$/i.test(style)) {
        ch = { title: text, blocks: [] };
        doc.chapters.push(ch);
      } else
        ch.blocks.push(
          block(
            text,
            /^heading/i.test(style) ? "heading" : "paragraph",
            "Paragraph " + (i + 1),
          ),
        );
    });
  } else if (files["META-INF/container.xml"]) {
    const name = first(xml("META-INF/container.xml"), "rootfile").getAttribute(
        "full-path",
      ),
      pkg = xml(name);
    doc.title = first(pkg, "title")?.textContent || doc.title;
    const parts = new Map(
      all(pkg, "item").map((n) => [n.id || n.getAttribute("id"), n]),
    );
    for (const ref of all(pkg, "itemref")) {
      const item = parts.get(ref.getAttribute("idref"));
      if (
        !item ||
        ref.getAttribute("linear") === "no" ||
        /\bnav\b/.test(item.getAttribute("properties") || "")
      )
        continue;
      const loc = path(name, item.getAttribute("href").split("#")[0]);
      if (!files[loc]) continue;
      const page = xml(loc);
      const ignoredRoles = new Set([
        "cover",
        "toc",
        "copyright-page",
        "pagebreak",
      ]);
      for (const node of page.querySelectorAll("*")) {
        const roles = (node.getAttribute("epub:type") || "").split(/\s+/);
        if (
          roles.some((role) => ignoredRoles.has(role)) ||
          ["pg-header", "pg-footer"].includes(node.id) ||
          node.matches("nav,script,style,.pg-boilerplate")
        )
          node.remove();
      }
      const body = first(page, "body");
      if (!body) continue;
      // Gutenberg's named publishing sections can share one file with the work.
      // Keep any narrative in the same spine item, including its first chapter.
      if (
        ["pg-header", "pg-footer"].includes(ref.getAttribute("idref")) &&
        !body.querySelector("p:not(.pg-boilerplate p)")
      )
        continue;
      const heading = body.querySelector("h1,h2,h3");
      const clean = (node) => node.textContent.replace(/\s+/g, " ").trim();
      const chapter = {
        title: heading ? clean(heading) : doc.title,
        blocks: [],
      };
      for (const node of body.querySelectorAll(
        "p,h1,h2,h3,h4,blockquote,li,figcaption,pre",
      )) {
        if (
          node === heading ||
          node.querySelector("p,h1,h2,h3,h4,blockquote,li,figcaption,pre")
        )
          continue;
        const text = clean(node);
        if (!text) continue;
        const role = /^h\d$/.test(node.localName)
          ? "heading"
          : { blockquote: "quote", li: "list", figcaption: "caption" }[
              node.localName
            ] || "paragraph";
        chapter.blocks.push(block(text, role, loc));
      }
      if (chapter.blocks.length) doc.chapters.push(chapter);
      else if (
        !/cover/i.test(ref.getAttribute("idref")) &&
        body.querySelector("img,image")
      )
        doc.warnings.push(
          loc + " is an illustrated EPUB section without readable text.",
        );
    }
  } else {
    const name = "ppt/presentation.xml",
      links = rels(name),
      presentation = xml(name),
      size = first(presentation, "sldSz"),
      ids = all(presentation, "sldId");
    for (const [index, id] of ids.entries()) {
      const loc = "Slide " + (index + 1);
      report("Reading " + loc + " of " + ids.length, index + 1, ids.length);
      const fileName = links.get(id.getAttributeNS(rns, "id")).file,
        slide = xml(fileName),
        related = rels(fileName);
      if (slide.documentElement.getAttribute("show") === "0") continue;
      const ch = { title: loc, blocks: [] },
        seen = new Set();
      const append = (text, role = "paragraph") => {
        text = text.trim();
        if (role === "notes")
          text = text.replace(/^click\s*#?\d+\s*[:\u2013-]\s*/i, "");
        if (!/[\p{L}\p{N}]/u.test(text)) return;
        if (text && !seen.has(text)) {
          ch.blocks.push(block(text, role, loc));
          seen.add(text);
        }
      };
      const pendingPictures = [];
      for (const shape of [...slide.getElementsByTagName("*")].filter((n) =>
        ["sp", "pic", "tbl", "chart"].includes(n.localName),
      )) {
        if (
          ["sp", "pic"].includes(shape.localName) &&
          outsideSlide(shape, size)
        )
          continue;
        if (shape.localName === "sp") {
          const type = first(shape, "ph")?.getAttribute("type");
          if (["ftr", "dt", "hdr", "sldNum"].includes(type)) continue;
          const ps = all(shape, "p")
            .map((p) =>
              all(p, "t")
                .map((t) => t.textContent)
                .join(""),
            )
            .filter(Boolean);
          if (["title", "ctrTitle"].includes(type) && ps.length) {
            ch.title = ps.join(" ");
            seen.add(ch.title);
          } else ps.forEach((p) => append(p, "list"));
        } else if (shape.localName === "tbl") {
          const rows = all(shape, "tr").map((r) =>
            all(r, "tc").map((c) =>
              all(c, "t")
                .map((t) => t.textContent)
                .join(" "),
            ),
          );
          for (const row of rows.slice(1))
            append(
              row.map((v, i) => (rows[0][i] || "") + ". " + v).join(". "),
              "table",
            );
        } else if (shape.localName === "chart") {
          const target = related.get(shape.getAttributeNS(rns, "id"));
          if (target)
            for (const ser of all(xml(target.file), "ser")) {
              const cat = first(ser, "cat"),
                val = first(ser, "val");
              if (cat && val) {
                const labels = all(cat, "pt").map((x) => x.textContent.trim());
                all(val, "pt").forEach((v, i) =>
                  append(
                    (labels[i] || "Value") + ". " + v.textContent.trim(),
                    "chart",
                  ),
                );
              } else
                doc.warnings.push(loc + " contains a chart that needs review.");
            }
        } else {
          const alt = first(shape, "cNvPr")?.getAttribute("descr"),
            target = related.get(
              first(shape, "blip")?.getAttributeNS(rns, "embed"),
            );
          if (alt) {
            append(alt, "caption");
            continue;
          }
          if (target && files[target.file]) {
            const image = new Blob([files[target.file]], {
              type: /png$/i.test(target.file) ? "image/png" : "image/jpeg",
            });
            let text = "";
            try {
              text = slideImageText(await recognize(image, report, true));
            } catch (error) {
              if (error.name === "AbortError") throw error;
            }
            if (text) append(text, "caption");
            else if (model) {
              const placeholder = block("", "caption", loc);
              ch.blocks.push(placeholder);
              pendingPictures.push({ image, placeholder });
            } else {
              doc.warnings.push(
                loc + " contains an image without readable text.",
              );
            }
          }
        }
      }
      await describeSlidePictures(
        pendingPictures,
        model,
        report,
        loc,
        seen,
        doc.warnings,
      );
      ch.blocks = ch.blocks.filter((b) => b.text);
      const notes = [...related.values()].find((r) => r.type === "notesSlide");
      if (notes)
        for (const sp of all(xml(notes.file), "sp"))
          if (first(sp, "ph")?.getAttribute("type") === "body")
            for (const p of all(sp, "p"))
              append(
                all(p, "t")
                  .map((n) => n.textContent)
                  .join(""),
                "notes",
              );
      doc.chapters.push(ch);
    }
  }
  doc.chapters = doc.chapters.filter(
    (c) => c.blocks.length || c.title !== doc.title,
  );
  if (
    files["ppt/presentation.xml"] &&
    /^(?:microsoft(?: office)? )?powerpoint presentation$|^presentation\d*$/i.test(
      doc.title.trim(),
    )
  ) {
    const title = doc.chapters[0]?.title;
    doc.title =
      title && !/^Slide \d+$/i.test(title)
        ? title
        : file.name.replace(/\.[^.]+$/, "");
  }
  return doc;
}
