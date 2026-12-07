"""Read Office Open XML directly. Relationships determine slide and chapter order."""

import io
import os
import posixpath
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from ..document import Block, Chapter, Document, clean
from .optical import recognize

NS = {
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "c": "http://schemas.openxmlformats.org/drawingml/2006/chart",
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
}
RID = "{" + NS["r"] + "}id"


def xml(z, name):
    raw = z.read(name)
    if b"<!DOCTYPE" in raw.upper() or b"<!ENTITY" in raw.upper():
        raise ValueError("Document contains an unsupported XML declaration.")
    return ET.fromstring(raw)


def package(path):
    z = zipfile.ZipFile(path)
    infos = z.infolist()
    if (
        len(infos) > 16000
        or sum(i.file_size for i in infos) > 600_000_000
        or any(i.file_size > 80_000_000 for i in infos)
    ):
        z.close()
        raise ValueError("Document exceeds the supported expanded size.")
    return z


def relationships(z, name):
    base = posixpath.dirname(name)
    rels = posixpath.join(base, "_rels", posixpath.basename(name) + ".rels")
    if rels not in z.namelist():
        return {}
    return {
        r.get("Id"): (
            r.get("Type", "").split("/")[-1],
            posixpath.normpath(posixpath.join(base, r.get("Target", ""))).lstrip("/"),
        )
        for r in xml(z, rels)
        if r.get("TargetMode") != "External"
    }


def paragraphs(shape):
    return [
        clean("".join(t.text or "" for t in p.iterfind(".//a:t", NS)))
        for p in shape.iterfind(".//a:p", NS)
    ]


def read_pptx(path, ai):
    from PIL import Image

    doc = Document(path.stem)
    with package(path) as z:
        if "docProps/core.xml" in z.namelist():
            core = xml(z, "docProps/core.xml")
            doc.title = core.findtext("{*}title") or path.stem
            doc.author = core.findtext("{*}creator") or ""
        rel = relationships(z, "ppt/presentation.xml")
        for num, ref in enumerate(
            xml(z, "ppt/presentation.xml").findall("p:sldIdLst/p:sldId", NS), 1
        ):
            name = rel[ref.get(RID)][1]
            s = xml(z, name)
            r = relationships(z, name)
            if s.get("show") == "0":
                continue
            loc = f"Slide {num}"
            ch = Chapter(loc)
            seen = set()

            def append(t, role="paragraph"):
                t = clean(t)
                if t and t.casefold() not in seen:
                    ch.blocks.append(Block(t, loc, role))
                    seen.add(t.casefold())

            # Placeholders outrank positions for titles. Author shape order breaks ties.
            shapes = s.find("p:cSld/p:spTree", NS)
            if shapes is None:
                continue
            for shape in shapes.iter():
                typ = shape.tag.split("}")[-1]
                if typ == "sp":
                    ph = shape.find("p:nvSpPr/p:nvPr/p:ph", NS)
                    kind = ph.get("type", "") if ph is not None else ""
                    ts = list(filter(None, paragraphs(shape)))
                    if kind in {"title", "ctrTitle"} and ts:
                        ch.title = " ".join(ts)
                        seen.add(ch.title.casefold())
                        continue
                    if kind in {"sldNum", "dt", "ftr", "hdr"}:
                        continue
                    for t in ts:
                        append(t)
                elif typ == "tbl":
                    rows = [
                        [
                            clean(" ".join(paragraphs(c)))
                            for c in row.findall("a:tc", NS)
                        ]
                        for row in shape.findall("a:tr", NS)
                    ]
                    if rows:
                        for row in rows[1:] or rows:
                            append(
                                ". ".join(
                                    f"{h}: {v}" if h and rows[1:] else v
                                    for h, v in zip(rows[0], row)
                                    if v
                                ),
                                "table",
                            )
                elif typ == "chart":
                    target = r.get(shape.get(RID))
                    if target:
                        for series in xml(z, target[1]).iterfind(".//c:ser", NS):
                            label = series.findtext("c:tx//c:v", "", NS)
                            cats = [
                                v.text or ""
                                for v in series.findall("c:cat//c:pt/c:v", NS)
                            ]
                            vals = [
                                v.text or ""
                                for v in series.findall("c:val//c:pt/c:v", NS)
                            ]
                            if len(cats) == len(vals) and vals:
                                append(
                                    (label + ". " if label else "")
                                    + ". ".join(
                                        f"{k}: {v}" for k, v in zip(cats, vals)
                                    ),
                                    "chart",
                                )
                            else:
                                doc.warnings.append(
                                    f"{loc}: check the chart's series and axis labels."
                                )
                elif typ == "pic":
                    alt = shape.find("p:nvPicPr/p:cNvPr", NS)
                    if alt is not None and alt.get("descr"):
                        append(alt.get("descr"), "description")
                        continue
                    blip = shape.find(".//a:blip", NS)
                    target = (
                        r.get(blip.get("{" + NS["r"] + "}embed"))
                        if blip is not None
                        else None
                    )
                    if target:
                        try:
                            with Image.open(io.BytesIO(z.read(target[1]))) as source:
                                if source.width * source.height > 16_000_000:
                                    raise ValueError("Image too large")
                                if min(source.size) < 95:
                                    continue
                                im = source.convert("RGB")
                            text = recognize(im)
                            if text:
                                append(text, "image text")
                            else:
                                reply = ai.query(
                                    "Describe informative visuals accurately in one short sentence. For decorative images or logos return SKIP. Never infer values.",
                                    "Slide title: " + ch.title,
                                    im,
                                    72,
                                )
                                if reply and reply.strip().upper() != "SKIP":
                                    append(reply, "description")
                                if not reply:
                                    doc.warnings.append(
                                        f"{loc}: image has no readable text or confirmed description."
                                    )
                        except (OSError, ValueError):
                            doc.warnings.append(
                                f"{loc}: embedded image could not be read."
                            )
            note = next((dst for kind, dst in r.values() if kind == "notesSlide"), None)
            if note:
                for shape in xml(z, note).iterfind(".//p:sp", NS):
                    ph = shape.find("p:nvSpPr/p:nvPr/p:ph", NS)
                    if ph is not None and ph.get("type") == "body":
                        for t in paragraphs(shape):
                            append(t, "notes")
            if not ch.blocks and ch.title == loc:
                doc.warnings.append(f"{loc}: no readable slide content.")
            elif ch.blocks or ch.title != loc:
                doc.chapters.append(ch)
    return doc


def read_legacy(path, ai):
    exe = os.getenv("FOLIO_SOFFICE") or shutil.which("soffice")
    if not exe:
        candidate = (
            Path(os.getenv("ProgramFiles", "C:/Program Files"))
            / "LibreOffice/program/soffice.exe"
        )
        if candidate.is_file():
            exe = str(candidate)
    if not exe:
        raise ValueError(
            "Legacy .ppt needs LibreOffice Impress. Install it or save the deck as .pptx."
        )
    with tempfile.TemporaryDirectory() as d:
        out = Path(d)
        subprocess.run(
            [
                exe,
                "-env:UserInstallation=" + (out / "profile").as_uri(),
                "--headless",
                "--convert-to",
                "pptx",
                "--outdir",
                d,
                str(path.resolve()),
            ],
            capture_output=True,
            check=True,
            timeout=150,
        )
        return read_pptx(out / (path.stem + ".pptx"), ai)


def read_docx(path):
    d = Document(path.stem)
    ch = Chapter(d.title)
    d.chapters.append(ch)
    with package(path) as z:
        for i, p in enumerate(
            xml(z, "word/document.xml").iterfind(".//w:body//w:p", NS), 1
        ):
            text = clean("".join(t.text or "" for t in p.findall(".//w:t", NS)))
            if not text:
                continue
            style = p.find("w:pPr/w:pStyle", NS)
            if style is not None and style.get("{" + NS["w"] + "}val", "").lower() in {
                "heading1",
                "title",
            }:
                ch = Chapter(text)
                d.chapters.append(ch)
            else:
                ch.blocks.append(Block(text, f"Paragraph {i}"))
    d.chapters = [c for c in d.chapters if c.blocks]
    return d
