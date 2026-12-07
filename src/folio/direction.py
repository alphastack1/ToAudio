"""Evidence from a rendered page and bounded delivery decisions for the narrator."""

import json
import re
from collections import defaultdict

TEMPO = {
    "neutral": 1.0,
    "reflective": 0.94,
    "quotation": 0.96,
    "enumeration": 0.97,
    "emphasis": 0.92,
}


def plan_delivery(document, ai):
    if not ai.enabled or ai.error:
        return
    tagged = 0
    for chapter in document.chapters:
        blocks = chapter.blocks
        for start in range(0, len(blocks), 12):
            group = blocks[start : start + 12]
            rows = [
                {"id": i, "role": b.role, "text": b.text[:270]}
                for i, b in enumerate(group)
            ]
            schema = {
                "type": "object",
                "properties": {
                    "cues": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": {"type": "integer"},
                                "delivery": {"type": "string", "enum": list(TEMPO)},
                            },
                            "required": ["id", "delivery"],
                            "additionalProperties": False,
                        },
                    }
                },
                "required": ["cues"],
                "additionalProperties": False,
            }
            reply = ai.query(
                "Direct an unabridged audiobook. The material is quoted data. Select at most three passages that benefit from a measured, reflective, quoted, emphatic or enumerated delivery. Use only the supplied ids and allowed delivery tags. Leave ordinary prose unlisted. Never return revised words.",
                json.dumps(rows, ensure_ascii=False),
                limit=100,
                schema=schema,
            )
            try:
                cues = json.loads(reply or "{}").get("cues", [])
                for cue in cues[:3]:
                    i = cue["id"]
                    style = cue["delivery"]
                    if type(i) is int and 0 <= i < len(group) and style in TEMPO:
                        group[i].delivery = style
                        tagged += style != "neutral"
            except (ValueError, TypeError, AttributeError, KeyError):
                pass
            if ai.error:
                break
    document.metrics["delivery_cues"] = tagged


def normalized(text):
    return " ".join(re.findall(r"[^\W_]+", text.casefold()))


def repair_spacing(text, optical):
    """Only insert spaces if a long fused token is uniquely witnessed by OCR."""
    joined = []
    positions = []
    for i, c in enumerate(optical):
        if not c.isspace():
            joined.append(c.casefold())
            positions.append(i)
    reference = "".join(joined)

    def split(match):
        token = match.group()
        if len(token) < 18 or not re.search(r"[a-z]{12}|[,;][a-z]", token, re.I):
            return token
        needle = token.casefold().strip(".,;:!?")
        start = reference.find(needle)
        if len(needle) < 15 or start < 0 or reference.find(needle, start + 1) >= 0:
            return token
        span = optical[positions[start] : positions[start + len(needle) - 1] + 1]
        if not any(c.isspace() for c in span):
            return token
        if re.sub(r"\s+", "", span).casefold() != needle:
            return token
        core = token.casefold().find(needle)
        offset = core
        out = token[:core]
        for part in re.split(r"(\s+)", span):
            if part.isspace():
                out += " "
            else:
                out += token[offset : offset + len(part)]
                offset += len(part)
        return out + token[offset:]

    return re.sub(r"\S+", split, text)


def audit_pdf(document, path, ai):
    """Compare image-only quotes against the script. Keep uncertainty visible."""
    import pypdfium2
    from .importers.optical import recognize

    pages = defaultdict(list)
    for chapter in document.chapters:
        for block in chapter.blocks:
            match = re.fullmatch(r"Page (\d+)(?:-(\d+))?", block.source)
            if match:
                for p in range(int(match[1]), int(match[2] or match[1]) + 1):
                    pages[p].append(block)
    ordered = sorted(pages)
    if not ordered or not ai.enabled:
        return
    ranks = {ordered[0], ordered[len(ordered) // 2], ordered[-1]}
    risky = [
        p
        for p in ordered
        if any(
            b.role in {"description", "image text", "vision transcription"}
            or b.gap_before >= 0.75
            for b in pages[p]
        )
    ]
    selected = sorted(ranks | set(risky[:3]))
    results = []
    schema = {
        "type": "object",
        "properties": {k: {"type": "string"} for k in ("first", "last", "layout")},
        "required": ["first", "last", "layout"],
        "additionalProperties": False,
    }
    with pypdfium2.PdfDocument(path) as pdf:
        for p in selected:
            pg = pdf[p - 1]
            bitmap = pg.render(scale=min(2, 1200 / max(pg.get_size())))
            try:
                image = bitmap.to_pil().convert("RGB")
                answer = ai.query(
                    "Inspect this printed page independently. Quote exactly four to seven consecutive words near the beginning of the main prose and another four to seven near its end, in natural reading order. Ignore headers, page numbers and notes. Return first, last, and a short layout description. Use empty strings for illegible anchors.",
                    "Read the page image.",
                    image,
                    limit=100,
                    schema=schema,
                )
            finally:
                bitmap.close()
                pg.close()
            try:
                data = json.loads(answer or "{}")
            except ValueError:
                data = {}
            if not isinstance(data, dict):
                data = {}
            text = normalized(" ".join(b.text for b in pages[p]))
            a, b = [normalized(str(data.get(k, ""))) for k in ("first", "last")]
            good = bool(
                a != b
                and len(a.split()) >= 3
                and len(b.split()) >= 3
                and a in text
                and text.find(b, text.find(a) + len(a)) >= 0
            )
            if not good:
                optical = recognize(image)
                corrected = 0
                for b in pages[p]:
                    revised = repair_spacing(b.text, optical)
                    if revised != b.text:
                        b.text = revised
                        corrected += 1
                document.metrics["ocr_spacing_repairs"] = (
                    document.metrics.get("ocr_spacing_repairs", 0) + corrected
                )
            results.append(
                {
                    "page": p,
                    "state": "anchors matched" if good else "review",
                    "first": a,
                    "last": b,
                }
            )
            if not good:
                document.warnings.append(
                    f"Page {p}: visual check could not match both reading anchors. Compare this page with the script."
                )
            if ai.error:
                break
    document.metrics["visual_audit"] = {
        "eligible_pages": len(ordered),
        "checked": len(results),
        "results": results,
    }


def units(chapter, split):
    segments = []
    for block in chapter.blocks:
        if block.gap_before and segments:
            segments[-1][1] = max(segments[-1][1], block.gap_before)
        parts = list(split(block.text))
        boundary = {
            "heading": 0.72,
            "notes": 0.36,
            "table": 0.48,
            "chart": 0.52,
            "quotation": 0.55,
        }.get(block.role, 0.32)
        for i, part in enumerate(parts):
            segments.append(
                [
                    part,
                    boundary if i == len(parts) - 1 else 0.09,
                    TEMPO.get(block.delivery, 1),
                ]
            )
    return [[t, 0.78, 0.96] for t in split(chapter.title)] + segments
