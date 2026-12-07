import posixpath
import re
from pathlib import Path
from urllib.parse import unquote

from ..document import Block, Chapter, Document, clean
from .article import read_article
from .network import fetch_article
from .office import package, read_docx, read_legacy, read_pptx, xml
from .pdf import read_pdf

FORMATS = {
    ".pdf",
    ".pptx",
    ".ppt",
    ".epub",
    ".docx",
    ".txt",
    ".md",
    ".html",
    ".htm",
    ".png",
    ".jpg",
    ".jpeg",
}


def read(path, ai, notes=False):
    if isinstance(path, str) and path.lower().startswith(("http://", "https://")):
        markup, origin = fetch_article(path)
        doc = read_article(markup, origin, ai)
        doc.chapters[0].blocks = ai.filter_blocks(doc.chapters[0].blocks)
    else:
        path = Path(path)
        ext = path.suffix.lower()
        if ext == ".pdf":
            doc = read_pdf(path, ai, notes)
        elif ext == ".pptx":
            doc = read_pptx(path, ai)
        elif ext == ".ppt":
            doc = read_legacy(path, ai)
        elif ext == ".docx":
            doc = read_docx(path)
        elif ext in {".htm", ".html"}:
            doc = read_article(
                path.read_text("utf-8-sig", errors="replace"), path.name, ai
            )
            doc.chapters[0].blocks = ai.filter_blocks(doc.chapters[0].blocks)
        elif ext == ".epub":
            doc = Document(path.stem)
            with package(path) as z:
                opf = (
                    xml(z, "META-INF/container.xml")
                    .find(".//{*}rootfile")
                    .get("full-path")
                )
                pkg = xml(z, opf)
                doc.title = pkg.findtext(".//{*}metadata/{*}title") or path.stem
                doc.author = pkg.findtext(".//{*}metadata/{*}creator") or ""
                items = {i.get("id"): i for i in pkg.findall(".//{*}manifest/{*}item")}
                for idx, entry in enumerate(pkg.findall(".//{*}spine/{*}itemref"), 1):
                    item = items.get(entry.get("idref"))
                    if (
                        item is None
                        or entry.get("linear") == "no"
                        or "nav" in item.get("properties", "").split()
                    ):
                        continue
                    target = posixpath.normpath(
                        posixpath.join(
                            posixpath.dirname(opf),
                            unquote(item.get("href", "").split("#")[0]),
                        )
                    )
                    try:
                        part = read_article(
                            z.read(target).decode("utf-8-sig", errors="replace"),
                            f"Section {idx}",
                        )
                    except ValueError:
                        continue
                    doc.chapters.extend(part.chapters)
        elif ext in {".png", ".jpg", ".jpeg"}:
            from PIL import Image

            from .optical import recognize

            with Image.open(path) as im:
                t = recognize(im) or ai.query(
                    "Transcribe the readable page accurately. Return UNREADABLE if uncertain.",
                    "Read this page.",
                    im,
                    480,
                )
            if not t or t.strip() == "UNREADABLE":
                raise ValueError(
                    "Unable to read the image. Enable local OCR or Bonsai vision."
                )
            doc = Document(
                path.stem, chapters=[Chapter(path.stem, [Block(clean(t), path.name)])]
            )
        elif ext in {".txt", ".md"}:
            doc = Document(path.stem)
            ch = Chapter(doc.title)
            doc.chapters.append(ch)
            for i, para in enumerate(
                re.split(
                    r"\n\s*\n|(?=^#{1,3} )",
                    path.read_text("utf-8-sig", errors="replace"),
                    flags=re.M,
                ),
                1,
            ):
                if ext == ".md" and para.startswith("#"):
                    head, _, para = para.partition("\n")
                    ch = Chapter(clean(head.strip("# ")))
                    doc.chapters.append(ch)
                if clean(para):
                    ch.blocks.append(Block(clean(para), f"Paragraph {i}"))
            doc.chapters = [c for c in doc.chapters if c.blocks]
        else:
            raise ValueError("Unsupported file type.")
    if not doc.chapters or not any(c.blocks or c.title for c in doc.chapters):
        raise ValueError("No readable content found.")
    from ..direction import audit_pdf,plan_delivery
    if isinstance(path,Path) and path.suffix.lower()==".pdf":audit_pdf(doc,path,ai)
    plan_delivery(doc,ai)
    doc.metrics.update(ai.stats)
    if ai.error:
        doc.warnings.append("Local AI was unavailable: " + ai.error)
    return doc
