import { assets } from "./resources.mjs";

export function isbnFrom(text, identifier = false) {
  const pattern = identifier
    ? /(?:^|\bisbn(?:-1[03])?[\s:]*)((?:97[89][\s-]*)?(?:\d[\s-]*){9}[\dX])(?=$|[^\dX])/gi
    : /\bisbn(?:-1[03])?[\s:]*((?:97[89][\s-]*)?(?:\d[\s-]*){9}[\dX])(?=$|[^\dX])/gi;
  for (const [, raw] of String(text || "").matchAll(pattern)) {
    const s = raw.replace(/[\s-]/g, "").toUpperCase();
    const sum = [...s].reduce(
      (n, c, i) =>
        n +
        (c === "X" ? 10 : Number(c)) *
          (s.length === 10 ? 10 - i : i % 2 ? 3 : 1),
      0,
    );
    if (s.length === 10 ? sum % 11 === 0 : s.length === 13 && sum % 10 === 0)
      return s;
  }
  return "";
}
const canvasBlob = (canvas) =>
  new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(Error("Could not draw cover."))),
      "image/jpeg",
      0.86,
    ),
  );

async function thumbnail(blob) {
  if (!blob || !blob.size || blob.size > 12e6) return null;
  const image = await createImageBitmap(blob);
  try {
    if (Math.min(image.width, image.height) < 20) return null;
    const scale = Math.min(1, 800 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await canvasBlob(canvas);
  } finally {
    image.close();
  }
}
async function lookup(isbn) {
  if (!isbn) return null;
  try {
    const response = await fetch(
      "https://covers.openlibrary.org/b/isbn/" + isbn + "-L.jpg?default=false",
      {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(4000),
      },
    );
    if (
      !response.ok ||
      !response.headers.get("content-type")?.startsWith("image/")
    )
      return null;
    return await thumbnail(await response.blob());
  } catch {
    return null;
  }
}
function titleCover(doc) {
  const canvas = document.createElement("canvas");
  canvas.width = 600;
  canvas.height = 800;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#f5f2eb";
  ctx.fillRect(0, 0, 600, 800);
  ctx.fillStyle = "#191919";
  ctx.fillRect(42, 84, 516, 3);
  ctx.font = "22px Georgia";
  ctx.fillText("ToAudio", 42, 65);
  const title = doc.title || "Audiobook";
  const words = title.split(/\s+/).filter(Boolean);
  ctx.font = "48px Georgia";
  let line = "",
    y = 250;
  for (const word of words) {
    if (line && ctx.measureText(line + " " + word).width > 516) {
      ctx.fillText(line, 42, y, 516);
      y += 60;
      line = "";
      if (y > 600) {
        line = "…";
        break;
      }
    }
    line = line ? line + " " + word : word;
  }
  ctx.fillText(line, 42, y, 516);
  ctx.fillRect(42, 710, 516, 2);
  ctx.font = "18px sans-serif";
  ctx.fillText("AUDIOBOOK", 42, 749);
  return canvasBlob(canvas);
}
async function pdfCover(file, online) {
  const pdfjs = await import(assets.pdf);
  pdfjs.GlobalWorkerOptions.workerSrc = assets.pdfWorker;
  const pdf = await pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    isEvalSupported: false,
  }).promise;
  try {
    if (online) {
      const meta = await pdf.getMetadata().catch(() => null);
      let isbn = isbnFrom(meta?.metadata?.get("dc:identifier"), true);
      for (let n = 1; !isbn && n <= Math.min(5, pdf.numPages); n++) {
        const page = await pdf.getPage(n);
        isbn = isbnFrom(
          (await page.getTextContent()).items.map((x) => x.str || "").join(" "),
        );
        page.cleanup();
      }
      const cover = await lookup(isbn);
      if (cover) return cover;
    }
    const page = await pdf.getPage(1),
      original = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({
      scale: 800 / Math.max(original.width, original.height),
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({
      canvasContext: canvas.getContext("2d"),
      viewport,
      background: "#ffffff",
    }).promise;
    return await canvasBlob(canvas);
  } finally {
    await pdf.destroy();
  }
}
async function officeCover(file, epub, online) {
  const { unzipSync } = await import(assets.zip);
  const archive = new Uint8Array(await file.arrayBuffer());
  const read = (path, limit) =>
    unzipSync(archive, {
      filter: (e) => e.name === path && e.originalSize <= limit,
    })[path];
  const xml = (path) => {
    const b = read(path, 2e6);
    return (
      b &&
      new DOMParser().parseFromString(
        new TextDecoder().decode(b),
        "application/xml",
      )
    );
  };
  const nodes = (root, name) =>
    root ? [...root.getElementsByTagNameNS("*", name)] : [];
  const resolve = (base, href) =>
    decodeURIComponent(
      new URL(href, "https://package.invalid/" + base).pathname.slice(1),
    );
  const preview = async (path) => {
    if (!path) return null;
    const bytes = read(path, 12e6);
    return bytes && (await thumbnail(new Blob([bytes])).catch(() => null));
  };
  if (!epub) {
    const part = nodes(xml("_rels/.rels"), "Relationship").find(
      (e) =>
        e.getAttribute("Type")?.endsWith("/thumbnail") &&
        e.getAttribute("TargetMode") !== "External",
    );
    for (const path of [
      part && resolve("", part.getAttribute("Target")),
      "docProps/thumbnail.jpeg",
      "docProps/thumbnail.png",
    ]) {
      const image = await preview(path);
      if (image) return image;
    }
    if (/\.pptx$/i.test(file.name)) {
      // Decks exported by other tools may omit the Office preview. Follow slide
      // order and use its illustration or authored text for a local cover.
      const pres = "ppt/presentation.xml";
      const rels = (part) => {
        const slash = part.lastIndexOf("/");
        return nodes(
          xml(
            part.slice(0, slash + 1) +
              "_rels/" +
              part.slice(slash + 1) +
              ".rels",
          ),
          "Relationship",
        );
      };
      const relNS =
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
      const slideLinks = rels(pres);
      for (const slideId of nodes(xml(pres), "sldId")) {
        const link = slideLinks.find(
          (n) =>
            n.getAttribute("Id") === slideId.getAttributeNS(relNS, "id") &&
            n.getAttribute("TargetMode") !== "External",
        );
        if (!link) continue;
        const path = resolve(pres, link.getAttribute("Target"));
        const slide = xml(path);
        if (!slide || slide.documentElement.getAttribute("show") === "0")
          continue;
        const imageLinks = rels(path);
        for (const item of nodes(slide, "blip")) {
          const pic = imageLinks.find(
            (n) =>
              n.getAttribute("Id") === item.getAttributeNS(relNS, "embed") &&
              n.getAttribute("TargetMode") !== "External",
          );
          if (pic) {
            const image = await preview(
              resolve(path, pic.getAttribute("Target")),
            );
            if (image) return image;
          }
        }
        const shapes = nodes(slide, "sp");
        const heading = shapes.find((shape) =>
          nodes(shape, "ph").some((n) =>
            ["title", "ctrTitle"].includes(n.getAttribute("type")),
          ),
        );
        const line = (node) =>
          nodes(node, "t")
            .map((n) => n.textContent)
            .join(" ")
            .trim();
        const title =
          (heading && line(heading)) || shapes.map(line).find(Boolean);
        if (title) return titleCover({ title });
        break;
      }
    }
    return null;
  }
  const opf = nodes(xml("META-INF/container.xml"), "rootfile")[0]?.getAttribute(
    "full-path",
  );
  if (!opf) return null;
  const pkg = xml(opf),
    items = nodes(pkg, "item");
  const legacy = nodes(pkg, "meta")
    .find((x) => x.getAttribute("name") === "cover")
    ?.getAttribute("content");
  const cover =
    items.find((i) =>
      i.getAttribute("properties")?.split(/\s+/).includes("cover-image"),
    ) || items.find((i) => legacy && i.getAttribute("id") === legacy);
  const guide = nodes(pkg, "reference").find(
    (x) => x.getAttribute("type") === "cover",
  );
  const href = cover?.getAttribute("href") || guide?.getAttribute("href");
  if (href) {
    let path = resolve(opf, href.split("#")[0]);
    if (/\.(?:x?html?|svg)$/i.test(path)) {
      const wrapper = xml(path),
        node = nodes(wrapper, "img")[0] || nodes(wrapper, "image")[0];
      const src =
        node?.getAttribute("src") ||
        node?.getAttribute("href") ||
        node?.getAttribute("xlink:href");
      if (src) path = resolve(path, src);
    }
    const image = await preview(path);
    if (image) return image;
  }
  if (online) {
    const isbn = nodes(pkg, "identifier")
      .map((x) => isbnFrom(x.textContent, true))
      .find(Boolean);
    return lookup(isbn);
  }
  return null;
}
export async function makeCover(source, doc, online = false) {
  try {
    const ext = source?.name?.split(".").pop().toLowerCase();
    let cover;
    if (ext === "pdf") cover = await pdfCover(source, online);
    else if (["epub", "pptx", "docx"].includes(ext))
      cover = await officeCover(source, ext === "epub", online);
    else if (["jpg", "jpeg", "png"].includes(ext))
      cover = await thumbnail(source);
    else if (doc.article && doc.coverImage) {
      const url = doc.coverImage;
      const embedded = /^data:image\/(?:jpeg|png|webp);base64,/i.test(url);
      if (
        embedded ||
        (typeof source === "string" &&
          new URL(url).origin === new URL(source).origin)
      ) {
        const r = await fetch(url, {
          credentials: "omit",
          referrerPolicy: "no-referrer",
          signal: AbortSignal.timeout(4000),
        });
        if (
          r.ok &&
          (embedded || r.headers.get("content-type")?.startsWith("image/"))
        )
          cover = await thumbnail(await r.blob());
      }
    }
    if (cover) return cover;
  } catch {
    /* A broken or inaccessible preview still gets a title cover. */
  }
  return titleCover(doc);
}
