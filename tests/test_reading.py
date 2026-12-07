import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from folio.assist import Assistant
from folio.document import Block
from folio.importers.article import read_article
from folio.importers.dispatch import read
from folio.importers.office import NS
from folio.importers.pdf import glue
from folio.speech import chunks


class ReadingTests(unittest.TestCase):
    def test_article_preserves_editorial_and_caption(self):
        markup = """<html><body><nav>Home</nav><article><h1>A public inquiry</h1>
        <p>The inquiry examined newsletter funding.</p><aside>Sponsored sales</aside>
        <div class="ad-slot"><p>Order a subscription.</p></div><h2>Findings</h2>
        <figure><figcaption>Figure one. The river in 2008.</figcaption></figure>
        <p>Local reporting continued.</p><section class="related-stories"><p>Also read</p></section>
        </article><footer>Cookie settings</footer></body></html>"""
        d = read_article(markup, "example")
        self.assertEqual(
            [b.text for b in d.chapters[0].blocks],
            [
                "The inquiry examined newsletter funding.",
                "Findings",
                "Figure one. The river in 2008.",
                "Local reporting continued.",
            ],
        )

    def test_model_cannot_remove_editorial_even_with_wrong_ids(self):
        ai = Assistant()
        blocks = [
            Block(t, "test")
            for t in (
                "The newsletter investigated advertising.",
                "Buy now and save today.",
                "The editorial discusses discount codes.",
            )
        ]
        with patch.object(ai, "query", return_value='{"omit":[0,1,2,140]}') as q:
            result = ai.filter_blocks(blocks)
        self.assertEqual(result, [blocks[0], blocks[2]])
        self.assertEqual(q.call_count, 1)
        self.assertEqual([row["id"] for row in json.loads(q.call_args.args[1])], [1])
        with patch.object(ai, "query", return_value="malformed"):
            self.assertEqual(ai.filter_blocks(blocks), blocks)

    def test_json_article_fallback(self):
        d = read_article(
            '<html><script type="application/ld+json">{"headline":"Story","articleBody":"First paragraph.\\nSecond paragraph."}</script><body><nav>Menu</nav></body></html>',
            "test",
        )
        self.assertEqual(d.title, "Story")
        self.assertEqual(len(d.chapters[0].blocks), 2)

    def test_hyphens_and_speech_chunks(self):
        self.assertEqual(glue("compul-", "sion"), "compulsion")
        self.assertEqual(glue("self-", "control"), "self-control")
        text = ("A complete sentence. Another complete sentence? " * 40).strip()
        parts = list(chunks(text))
        self.assertEqual(" ".join(parts), text)
        self.assertLessEqual(max(map(len, parts)), 305)

    def test_pptx_order_hidden_notes_and_table(self):
        def shape(kind, text):
            return f'<p:sp><p:nvSpPr><p:nvPr><p:ph type="{kind}"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>{text}</a:t></a:r></a:p></p:txBody></p:sp>'

        def doc(tag, body, attrs=""):
            return (
                "<"
                + tag
                + " "
                + attrs
                + " "
                + " ".join(f'xmlns:{k}="{v}"' for k, v in NS.items())
                + ">"
                + body
                + "</"
                + tag
                + ">"
            )

        def rels(pairs):
            return (
                "<Relationships>"
                + "".join(
                    f'<Relationship Id="{i}" Type="urn/{t}" Target="{v}"/>'
                    for i, t, v in pairs
                )
                + "</Relationships>"
            )

        def cell(text):
            return f"<a:tc><a:p><a:r><a:t>{text}</a:t></a:r></a:p></a:tc>"

        table = (
            "<a:tbl><a:tr>"
            + cell("Month")
            + cell("Tickets")
            + "</a:tr><a:tr>"
            + cell("March")
            + cell("17")
            + "</a:tr></a:tbl>"
        )
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "test.pptx"
            with ZipFile(path, "w") as z:
                z.writestr(
                    "ppt/presentation.xml",
                    doc(
                        "p:presentation",
                        '<p:sldIdLst><p:sldId r:id="b"/><p:sldId r:id="a"/></p:sldIdLst>',
                    ),
                )
                z.writestr(
                    "ppt/_rels/presentation.xml.rels",
                    rels(
                        [
                            ("a", "slide", "slides/slide1.xml"),
                            ("b", "slide", "slides/slide2.xml"),
                        ]
                    ),
                )
                z.writestr(
                    "ppt/slides/slide1.xml",
                    doc(
                        "p:sld",
                        "<p:cSld><p:spTree>"
                        + shape("title", "Hidden")
                        + "</p:spTree></p:cSld>",
                        'show="0"',
                    ),
                )
                z.writestr(
                    "ppt/slides/slide2.xml",
                    doc(
                        "p:sld",
                        "<p:cSld><p:spTree>"
                        + shape("title", "Operations")
                        + shape("body", "On schedule")
                        + shape("ftr", "Footer")
                        + table
                        + "</p:spTree></p:cSld>",
                    ),
                )
                z.writestr(
                    "ppt/slides/_rels/slide2.xml.rels",
                    rels([("n", "notesSlide", "../notesSlides/notesSlide1.xml")]),
                )
                z.writestr(
                    "ppt/notesSlides/notesSlide1.xml",
                    doc(
                        "p:notes",
                        shape("body", "On schedule")
                        + shape("body", "The early train ran on Sundays."),
                    ),
                )
            d = read(path, Assistant(False))
            self.assertEqual([c.title for c in d.chapters], ["Operations"])
            self.assertEqual(
                [b.text for b in d.chapters[0].blocks],
                [
                    "On schedule",
                    "Month: March. Tickets: 17",
                    "The early train ran on Sundays.",
                ],
            )

    def test_mixed_pdf_keeps_native_and_scanned_content(self):
        from PIL import Image
        from pypdf import PdfReader, PdfWriter

        def pdf_with_text(text):
            from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

            writer = PdfWriter()
            page = writer.add_blank_page(600, 180)
            font = DictionaryObject(
                {
                    NameObject("/Type"): NameObject("/Font"),
                    NameObject("/Subtype"): NameObject("/Type1"),
                    NameObject("/BaseFont"): NameObject("/Helvetica"),
                }
            )
            page[NameObject("/Resources")] = DictionaryObject(
                {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
            )
            stream = DecodedStreamObject()
            stream.set_data(f"BT /F1 20 Tf 50 80 Td ({text}) Tj ET".encode())
            page[NameObject("/Contents")] = writer._add_object(stream)
            file = io.BytesIO()
            writer.write(file)
            file.seek(0)
            return file

        with tempfile.TemporaryDirectory() as tmp:
            scan = io.BytesIO()
            Image.new("RGB", (600, 180), "white").save(scan, "PDF")
            scan.seek(0)
            writer = PdfWriter()
            writer.append(PdfReader(pdf_with_text("Native opening line.")))
            writer.append(PdfReader(scan))
            path = Path(tmp) / "mixed.pdf"
            writer.write(path)
            with patch(
                "folio.importers.pdf.recognize", return_value="Scanned closing line."
            ) as ocr:
                d = read(path, Assistant(False))
            ocr.assert_called_once()
            self.assertIn("Native opening line.", d.transcript())
            self.assertIn("Scanned closing line.", d.transcript())
            self.assertEqual(d.metrics["ocr_pages"], 1)
