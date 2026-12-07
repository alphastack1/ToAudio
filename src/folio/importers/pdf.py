"""Choose native text or OCR per page. Preserve paragraphs across running furniture."""

import re
from collections import Counter
from statistics import median

from ..document import Block, Chapter, Document, clean
from .optical import recognize


def key(s):
    return re.sub(r"[^a-z0-9]", "", s.casefold())


def glue(a, b):
    if re.search(r"[^\W\d_]-$", a) and b[:1].islower():
        prefix = re.search(r"([\w]+)-$", a).group(1).lower()
        if prefix in {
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
        }:
            return a + b
        return a[:-1] + b
    return (a + " " + b).strip()


def extract_lines(page):
    if not page.chars:
        return []
    # A wide, continuously empty central gutter indicates separate columns.
    words = page.extract_words()
    w = page.width
    left = [x for x in words if x["x1"] < w * 0.48]
    right = [x for x in words if x["x0"] > w * 0.52]
    crossing = [x for x in words if x["x0"] < w * 0.52 and x["x1"] > w * 0.48]
    if len(left) > 24 and len(right) > 24 and len(crossing) < 2:
        regions = [
            page.crop((0, 0, w * 0.5, page.height)),
            page.crop((w * 0.5, 0, w, page.height)),
        ]
    else:
        regions = [page]
    lines = []
    for col, r in enumerate(regions):
        for line in r.extract_text_lines(layout=False, return_chars=True):
            chars = line.pop("chars")
            if chars:
                size = median(c["size"] for c in chars)
                # Note callouts are smaller raised digits; years/body digits stay intact.
                drop = {
                    id(c)
                    for c in chars
                    if c["text"].isdigit()
                    and c["size"] < size * 0.82
                    and c["bottom"] < median(x["bottom"] for x in chars) - 1
                }
                if drop:
                    from pdfplumber.utils import extract_text

                    line["text"] = extract_text([c for c in chars if id(c) not in drop])
            line["col"] = col
            line["text"] = clean(line["text"])
            lines.append(line)
    return [line for line in lines if line["text"]]


def read_pdf(path, ai, include_notes=False):
    import pdfplumber
    import pypdfium2
    from pypdf import PdfReader

    reader = PdfReader(path)
    meta = reader.metadata or {}
    title = clean(meta.get("/Title") or path.stem)
    author = clean(meta.get("/Author") or "")
    doc = Document(title, author)
    marks = {}

    def visit(entries):
        for e in entries:
            if isinstance(e, list):
                visit(e)
            else:
                try:
                    marks.setdefault(
                        reader.get_destination_page_number(e) + 1, clean(e.title)
                    )
                except (ValueError, TypeError, AttributeError):
                    pass

    visit(reader.outline)
    with pdfplumber.open(path) as pdf:
        pages = []
        keys = Counter()
        for p in pdf.pages:
            lines = extract_lines(p)

            def edge(line):
                return line["top"] < p.height * 0.14 or line["bottom"] > p.height * 0.89

            keys.update(set(key(line["text"]) for line in lines if edge(line)))
            images = []
            for item in p.images:
                box = (
                    max(0, item["x0"]),
                    max(0, item["top"]),
                    min(p.width, item["x1"]),
                    min(p.height, item["bottom"]),
                )
                fraction = (
                    max(0, box[2] - box[0])
                    * max(0, box[3] - box[1])
                    / (p.width * p.height)
                )
                if 0.065 <= fraction and min(box[2] - box[0], box[3] - box[1]) > 40:
                    images.append((box, fraction))
            drawings = len(p.curves) + len(p.lines) + len(p.rects)
            pages.append((lines, p.height, images, drawings))

            p.close()
    active = Chapter(title)
    doc.chapters.append(active)
    skip = False
    native = 0
    ocr = 0
    raster = None
    visuals = 0

    def rendered(number):
        nonlocal raster
        if raster is None:
            raster = pypdfium2.PdfDocument(path)
        pg = raster[number - 1]
        try:
            bitmap = pg.render(scale=2.0)
            try:
                return bitmap.to_pil().convert("RGB")
            finally:
                bitmap.close()
        finally:
            pg.close()

    try:
        for num, (lines, h, images, drawings) in enumerate(pages, 1):
            mark = marks.get(num)
            if mark:
                skip = mark.casefold() in {
                    "contents",
                    "table of contents",
                    "copyright",
                    "index",
                } or (
                    not include_notes
                    and mark.casefold()
                    in {"notes", "endnotes", "references", "bibliography"}
                )
                if not skip:
                    active = Chapter(mark)
                    doc.chapters.append(active)
            if skip:
                continue
            loc = f"Page {num}"
            raw = " ".join(line["text"] for line in lines)
            corrupt = raw.count("(cid:") >= 3 or raw.count(chr(0xFFFD)) > max(
                2, len(raw) * 0.02
            )
            if not lines or corrupt:
                if not images and not drawings and not corrupt:
                    continue
                # Image-only cover followed by a native title leaf and a bookmarked body.
                if (
                    num == 1
                    and len(pages) > 1
                    and marks
                    and key(title)
                    in key(" ".join(line["text"] for line in pages[1][0]))
                ):
                    continue
                img = rendered(num)
                words = recognize(img)
                ocr += 1
                if words:
                    active.blocks.append(Block(clean(words), loc))
                else:
                    description = ai.query(
                        "Transcribe all clearly readable text in order. Use SKIP for blank or decorative pages. If there is a diagram with no legible text, give one factual sentence. If illegible answer UNREADABLE.",
                        "Read this page.",
                        img,
                        800,
                    )
                    if description and description.upper() not in {
                        "SKIP",
                        "UNREADABLE",
                    }:
                        active.blocks.append(
                            Block(clean(description), loc, "vision transcription")
                        )
                    doc.warnings.append(
                        f"{loc}: check the image-only page against the source."
                    )
                continue
            native += 1
            if len(lines) <= 4 and key(" ".join(line["text"] for line in lines)) == key(
                title
            ):
                continue
            kept = []
            for line in lines:
                t = line["text"]
                edge = line["top"] < h * 0.14 or line["bottom"] > h * 0.89
                stripped = re.sub(
                    r"^(?:\d+|[ivx]+)\s+|\s+(?:\d+|[ivx]+)$", "", t, flags=re.I
                )
                if edge and (
                    re.fullmatch(r"\d+|[ivxlcdm]+", t, re.I)
                    or keys[key(t)] >= 3
                    or key(stripped) in {key(title), key(active.title)}
                ):
                    continue
                if (mark and key(t) == key(mark)) or (
                    len(t) > 8 and key(t) == key(title)
                ):
                    continue
                kept.append(line)
            if not kept:
                continue
            left = median(line["x0"] for line in kept)
            prev = None
            paragraph = ""
            gap_before=0.0
            line_height=median(max(1,l["bottom"]-l["top"]) for l in kept)
            for line in kept:
                new = prev is not None and (
                    line["col"] != prev["col"]
                    or line["top"] - prev["bottom"] > 6
                    or line["x0"] > left + 5
                    and prev["x0"] <= left + 5
                )
                if new and paragraph:
                    active.blocks.append(Block(paragraph,loc,gap_before=gap_before))
                    gap=(line["top"]-prev["bottom"])/line_height if line["col"]==prev["col"] else 0
                    gap_before=.95 if gap>=1.8 else .60 if gap>=.85 else 0.0
                    paragraph = ""
                paragraph = glue(paragraph, line["text"])
                prev = line
            if paragraph:
                active.blocks.append(Block(paragraph, loc,gap_before=gap_before))
            # Stitch the first paragraph back to a preceding unfinished sentence.
            first = next((i for i, b in enumerate(active.blocks) if b.source == loc), 0)
            if first > 0 and not mark:
                old, new = active.blocks[first - 1 : first + 1]
                if old.role == "paragraph" and (
                    old.text.endswith("-")
                    or new.text[:1].islower()
                    and not re.search(r'[.!?]["”’]?$', old.text)
                ):
                    old.text = glue(old.text, new.text)
                    old.source = old.source.split("–")[0] + f"–{num}"
                    del active.blocks[first]
            for box, fraction in images:
                if fraction > 0.84 and len(raw) > 180:
                    continue
                if (
                    any(
                        box[0] <= line["x0"]
                        and line["x1"] <= box[2]
                        and box[1] <= line["top"]
                        and line["bottom"] <= box[3]
                        for line in lines
                    )
                    and fraction > 0.65
                ):
                    continue
                img = rendered(num)
                crop = img.crop(tuple(round(x * 2) for x in box))
                words = clean(recognize(crop))
                visuals += 1
                if words and key(words) in key(raw):
                    continue
                if words:
                    active.blocks.append(Block(words, loc, "image text"))
                    continue
                desc = ai.query(
                    "Describe factual information visible in this illustration in one sentence. For decorative art return SKIP. Never invent values.",
                    "Read the figure on this page.",
                    crop,
                    96,
                )
                if desc and desc.strip().upper() not in {"SKIP", "UNREADABLE"}:
                    active.blocks.append(Block(clean(desc), loc, "description"))
                else:
                    doc.warnings.append(f"{loc}: check the embedded illustration.")
    finally:
        if raster:
            raster.close()
    doc.chapters = [c for c in doc.chapters if c.blocks]
    if (
        marks
        and len(doc.chapters) > 1
        and doc.chapters[0].title == title
        and min(marks) > 1
    ):
        front = doc.chapters[0]
        if marks[min(marks)].casefold() in {
            "contents",
            "table of contents",
        } and re.search(
            r"copyright|university press|all rights reserved|library of congress",
            " ".join(b.text for b in front.blocks),
            re.I,
        ):
            doc.chapters.pop(0)
    doc.metrics.update(
        pages=len(pages), native_pages=native, ocr_pages=ocr, figures_inspected=visuals
    )
    return doc


def cover(path, destination):
    """Attach page one only when a large embedded image makes it a plausible cover."""
    import logging

    import pdfplumber
    import pypdfium2

    try:
        with pdfplumber.open(path, pages=[1]) as pdf:
            page = pdf.pages[0]
            if len(page.chars) > 140 or not any(
                img["width"] * img["height"] > 0.55 * page.width * page.height
                for img in page.images
            ):
                return
        with pypdfium2.PdfDocument(path) as pdf:
            page = pdf[0]
            bitmap = page.render(scale=1.6)
            try:
                image = bitmap.to_pil().convert("RGB")
                image.thumbnail((800, 1100))
                image.save(destination, quality=85)
            finally:
                bitmap.close()
                page.close()
    except Exception as error:
        logging.getLogger(__name__).info("Could not render the cover: %s", error)
