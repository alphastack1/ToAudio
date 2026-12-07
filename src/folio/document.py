"""The common, serializable reading script. Locations are one-based."""

import re
import unicodedata
from dataclasses import asdict, dataclass, field


def clean(text):
    return re.sub(
        r"\s+", " ", unicodedata.normalize("NFKC", text).replace("\u00ad", "")
    ).strip()


@dataclass
class Block:
    text: str
    source: str
    role: str = "paragraph"
    gap_before: float = 0.0
    delivery: str = "neutral"


@dataclass
class Chapter:
    title: str
    blocks: list[Block] = field(default_factory=list)


@dataclass
class Document:
    title: str
    author: str = ""
    chapters: list[Chapter] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    metrics: dict = field(default_factory=dict)

    def serialize(self):
        return asdict(self)

    @classmethod
    def restore(cls, value):
        chapters = [
            Chapter(c["title"], [Block(**b) for b in c["blocks"]])
            for c in value["chapters"]
        ]
        return cls(
            value["title"],
            value.get("author", ""),
            chapters,
            value.get("warnings", []),
            value.get("metrics", {}),
        )

    def transcript(self):
        return "\n\n".join(
            [self.title]
            + [
                c.title + "\n\n" + "\n\n".join(b.text for b in c.blocks)
                for c in self.chapters
            ]
        )
