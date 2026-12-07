"""Run from a portable checkout or a source installation."""

import json
import os
import site
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def configure():
    sys.path.insert(0, str(ROOT / "src"))
    settings = ROOT / "temp-space" / "local.json"
    host = json.loads(settings.read_text("utf-8-sig")) if settings.is_file() else {}
    if host.get("data"):
        os.environ.setdefault("FOLIO_DATA", str((ROOT / host["data"]).resolve()))
    speech = os.environ.get("FOLIO_SPEECH_SITE") or host.get("speech_site")
    sibling = ROOT.parent / "TTS-STT-APP" / "venv" / "Lib" / "site-packages"
    if sys.prefix == sys.base_prefix:
        for candidate in (speech, sibling):
            if candidate and Path(candidate).is_dir():
                site.addsitedir(str(candidate))
                break


if __name__ == "__main__":
    configure()
    from folio.cli import main

    main()
