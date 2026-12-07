"""Extract a single article locally. Never execute scripts or load subresources."""

import json
import re
from dataclasses import dataclass, field
from html.parser import HTMLParser

from ..document import Block, Chapter, Document, clean

VOID = set(
    "area base br col embed hr img input link meta param source track wbr".split()
)
DROP = set(
    "aside nav footer script style form button dialog iframe svg canvas noscript template menu".split()
)
JUNK = re.compile(
    r"(?:^|[\W_])(ad|ads|advert|advertisement|advertising|promo|sponsor(?:ed)?|sidebar|outbrain|taboola|recommend(?:ed|ations)?|related|newsletter|cookie|consent|share|social|comments?|paywall|subscribe|breadcrumb)(?:$|[\W_])",
    re.I,
)
LABEL = re.compile(
    r"^(?:advertisement|sponsored (?:content|links)|skip past newsletter promotion|after newsletter promotion|view image in fullscreen|free newsletter\s*\|\s*weekly|also read|related (?:articles|stories)|sign up for our newsletter)\s*[:.]?$",
    re.I,
)
BLOCKS = {
    "p",
    "li",
    "blockquote",
    "h1",
    "h2",
    "h3",
    "h4",
    "figcaption",
    "dt",
    "dd",
    "pre",
    "td",
    "th",
}


@dataclass
class Node:
    tag: str
    attrs: dict = field(default_factory=dict)
    children: list = field(default_factory=list)

    def words(self):
        return "".join(c if isinstance(c, str) else c.words() for c in self.children)

    def walk(self):
        yield self
        for child in self.children:
            if isinstance(child, Node):
                yield from child.walk()


class Tree(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("root")
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        if tag in {"li", "p"} and self.stack[-1].tag == tag:
            self.stack.pop()
        n = Node(tag, {k: v or "" for k, v in attrs})
        self.stack[-1].children.append(n)
        if tag == "br":
            n.children.append(" ")
        if tag not in VOID:
            if len(self.stack) > 220:
                raise ValueError("HTML nesting is too deep.")
            self.stack.append(n)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        self.stack[-1].children.append(data)


def excluded(n):
    a = n.attrs
    labels = " ".join(
        a.get(k, "")
        for k in ("class", "id", "role", "aria-label", "data-testid", "data-component")
    )
    return (
        n.tag in DROP
        or JUNK.search(labels)
        or "hidden" in a
        or a.get("aria-hidden") == "true"
        or a.get("role") in {"banner", "navigation", "contentinfo"}
        or re.search(r"display\s*:\s*none", a.get("style", ""), re.I)
    )


def prune(n):
    kept = []
    for c in n.children:
        if isinstance(c, Node):
            if excluded(c):
                continue
            prune(c)
        kept.append(c)
    n.children = kept


def leaves(n):
    if n.tag in BLOCKS and not any(x is not n and x.tag in BLOCKS for x in n.walk()):
        t = clean(n.words())
        if t and not LABEL.match(t):
            yield n.tag, t
        return
    # Preserve leading bullet text when a list item also contains a nested list.
    pending = []
    for c in n.children:
        if isinstance(c, str) or not any(x.tag in BLOCKS for x in c.walk()):
            pending.append(c if isinstance(c, str) else c.words())
        else:
            t = clean("".join(pending))
            pending = []
            if t and n.tag in BLOCKS and not LABEL.match(t):
                yield n.tag, t
            yield from leaves(c)
    t = clean("".join(pending))
    if (
        t
        and (
            n.tag in BLOCKS
            or n.tag in {"div", "article", "main", "body", "section"}
            and len(t) > 36
        )
        and not LABEL.match(t)
    ):
        yield n.tag, t


def read_article(markup, origin, ai=None):
    tree = Tree()
    tree.feed(markup)
    nodes = list(tree.root.walk())
    meta = {
        n.attrs.get("property", n.attrs.get("name", "")).lower(): n.attrs.get(
            "content", ""
        )
        for n in nodes
        if n.tag == "meta"
    }
    title = clean(
        meta.get("og:title", "")
        or next((n.words() for n in nodes if n.tag == "title"), "")
    )
    ld = []

    def collect(obj):
        if isinstance(obj, list):
            for item in obj:
                collect(item)
        elif isinstance(obj, dict):
            if isinstance(obj.get("articleBody"), str):
                ld.append(obj)
            collect(obj.get("@graph", [])) if "@graph" in obj else None

    for n in nodes:
        if n.tag == "script" and "ld+json" in n.attrs.get("type", ""):
            try:
                collect(json.loads(n.words()))
            except (ValueError, RecursionError):
                pass
    prune(tree.root)
    nodes = list(tree.root.walk())
    candidates = [
        n
        for n in nodes
        if n.tag in {"article", "main", "section", "div", "body"}
        or n.attrs.get("role") == "main"
    ]

    def score(n):
        items = list(leaves(n))
        prose = sum(
            min(650, len(t)) for k, t in items if k in {"p", "li", "blockquote", "div"}
        )
        links = sum(len(clean(x.words())) for x in n.walk() if x.tag == "a")
        return (prose - links * 0.9) * (
            1.8
            if n.tag == "article"
            else 1.45
            if n.tag == "main" or n.attrs.get("role") == "main"
            else 1
        )

    # Restrict competing containers to avoid quadratic traversal on large pages.
    semantic = [
        n
        for n in candidates
        if n.tag in {"main", "article"} or n.attrs.get("role") == "main"
    ]
    pool = (
        semantic
        or [
            n
            for n in candidates
            if n.tag == "body"
            or any(isinstance(c, Node) and c.tag == "p" for c in n.children)
        ][:150]
    )
    main = max(pool or [tree.root], key=score)
    warnings = []
    attempted = 0
    for figure in (n for n in main.walk() if n.tag == "figure"):
        if any(n.tag == "figcaption" and clean(n.words()) for n in figure.walk()):
            continue
        image = next((n for n in figure.walk() if n.tag == "img"), None)
        if image is None:
            continue
        caption = clean(image.attrs.get("alt", ""))
        if caption.lower() in {"image", "photo", "picture", "figure"}:
            caption = ""
        if not caption and ai is not None and attempted < 4:
            from .figures import describe_figure

            attempted += 1
            try:
                caption = describe_figure(image, origin, ai)
            except (OSError, ValueError):
                caption = ""
            if not caption:
                warnings.append(
                    "Check the article's uncaptioned figure against the source."
                )
        if caption:
            figure.children.append(Node("figcaption", children=[caption]))
    items = list(leaves(main))
    headline = next((t for k, t in items if k == "h1"), "")
    title = headline or title or "Web article"
    body = [(k, t) for k, t in items if t.casefold() != title.casefold()]
    if len(" ".join(t for _, t in body)) < 100 and ld:
        record = max(ld, key=lambda v: len(v["articleBody"]))
        title = clean(record.get("headline", title))
        body = [
            ("p", clean(t)) for t in record["articleBody"].splitlines() if t.strip()
        ]
    if not body:
        raise ValueError(
            "No readable article found. Save the article as PDF or HTML and drop it here."
        )
    return Document(
        title,
        clean(meta.get("author", "")),
        [
            Chapter(
                title,
                [
                    Block(t, origin, "heading" if k.startswith("h") else "paragraph")
                    for k, t in body
                ],
            )
        ],
        warnings=warnings,
    )
