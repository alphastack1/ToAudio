"""Read only editorial figures inside the article the reader has selected."""

import base64
import io
from urllib.parse import urljoin, urlsplit

from PIL import Image

from ..document import clean
from .network import fetch_image
from .optical import recognize


def describe_figure(node, origin, ai):
    address = node.attrs.get("src", "")
    if address.startswith(
        ("data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64,")
    ):
        encoded = address.split(",", 1)[1]
        if len(encoded) > 8_000_000:
            return ""
        raw = base64.b64decode(encoded, validate=True)
    elif urlsplit(origin).scheme in {"https", "http"} and address:
        raw = fetch_image(urljoin(origin, address), origin)
    else:
        return ""
    with Image.open(io.BytesIO(raw)) as im:
        if im.width * im.height > 16_000_000 or min(im.size) < 70:
            return ""
        image = im.convert("RGB")
    words = recognize(image)
    if words:
        return clean(words)
    result = ai.query(
        "Describe the factual information in this editorial figure in one sentence. For decoration, unreadable figures or logos, return SKIP.",
        "Read the editorial figure.",
        image,
        100,
    )
    return (
        clean(result) if result and result.upper() not in {"SKIP", "UNREADABLE"} else ""
    )
