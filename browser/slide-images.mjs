import { ask } from "./models.mjs";

export function slideImageText({ lines }) {
  return lines
    .filter(
      (line) => line.confidence >= 65 && /[\p{L}\p{N}]{2}/u.test(line.text),
    )
    .map((line) => line.text.trim())
    .join(" ");
}

// Keep full-size OCR separate from the lower-resolution visual description.
async function numberedSheet(pictures) {
  const columns = Math.min(2, pictures.length);
  const tile = pictures.length === 1 ? 384 : 224;
  const canvas = document.createElement("canvas");
  canvas.width = columns * tile;
  canvas.height = Math.ceil(pictures.length / columns) * (tile + 22);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const readable = new Set();
  for (const [i, pic] of pictures.entries()) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(pic.image);
      const x = (i % columns) * tile;
      const y = Math.floor(i / columns) * (tile + 22);
      const scale = Math.min(tile / bitmap.width, tile / bitmap.height);
      const w = bitmap.width * scale,
        h = bitmap.height * scale;
      ctx.drawImage(bitmap, x + (tile - w) / 2, y + 22 + (tile - h) / 2, w, h);
      ctx.fillStyle = "black";
      ctx.font = "bold 16px sans-serif";
      ctx.fillText(String(i + 1), x + 6, y + 17);
      readable.add(i + 1);
    } catch {
      // A format unsupported by the browser must not hide the other pictures.
    } finally {
      bitmap?.close();
    }
  }
  const image = readable.size
    ? await new Promise((resolve) => canvas.toBlob(resolve, "image/png"))
    : null;
  return { image, readable };
}

export async function describeSlidePictures(
  pictures,
  model,
  report,
  location,
  seen,
  warnings,
) {
  const groupSize = 4;
  for (let start = 0; start < pictures.length; start += groupSize) {
    const group = pictures.slice(start, start + groupSize);
    const end = start + group.length;
    report(
      "Bonsai checking slide images " +
        (start + 1) +
        (group.length > 1 ? "–" + end : "") +
        " of " +
        pictures.length +
        " on " +
        location.toLowerCase(),
      start,
      pictures.length,
      "images",
    );
    const { image, readable } = await numberedSheet(group);
    const result =
      image &&
      (await ask(
        model,
        'These are numbered pictures from one slide. For each numbered picture, give one short factual caption about what is visible. Use an empty string for decorations or unclear pictures. Return a JSON object keyed by the printed picture numbers. Example format: {"1":"...","2":""}.',
        image,
        group.length * 36 + 24,
      ));
    let missing = 0;
    for (const [i, { placeholder }] of group.entries()) {
      const value = result?.[String(i + 1)];
      if (!readable.has(i + 1) || typeof value !== "string") {
        missing++;
        continue;
      }
      const caption = value.trim();
      if (caption && !seen.has(caption)) {
        placeholder.text = caption;
        seen.add(caption);
      }
    }
    if (missing)
      warnings.push(
        location +
          " has " +
          missing +
          " slide image" +
          (missing === 1 ? "" : "s") +
          " without a verified description.",
      );
  }
}
