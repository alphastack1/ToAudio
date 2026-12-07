import json
import re
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from scripts import build_browser


class BrowserReleaseTests(unittest.TestCase):
    def test_a_changed_dependency_gets_a_complete_new_offline_release(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            browser = root / "browser"
            browser.mkdir()
            (browser / "toaudio-share.jpg").write_bytes(b"share card")
            for icon in ("favicon.ico", "favicon.svg"):
                (browser / icon).write_bytes(icon.encode())
            (browser / "index.html").write_text('<script type="module" src="./studio.mjs"></script>', "utf-8")
            (browser / "conversion.html").write_text('import "./voice.mjs"', "utf-8")
            (browser / "voice.mjs").write_text("export const speed = 1;", "utf-8")
            (browser / "studio.mjs").write_text(
                'import {speed} from "./voice.mjs";', "utf-8"
            )
            (browser / "offline.js").write_text(
                'const version="__VERSION__";const files="__FILES__";', "utf-8"
            )
            with patch.object(build_browser, "ROOT", root), patch.object(
                build_browser, "PUBLIC", root / "dist"
            ):
                def read_release():
                    folder = build_browser.build()
                    self.assertEqual((folder / "toaudio-share.jpg").read_bytes(), (browser / "toaudio-share.jpg").read_bytes())
                    html = (folder / "index.html").read_text("utf-8")
                    entry = re.search(r'src="\./(studio\.[0-9a-f]+\.mjs)"', html)[1]
                    code = (folder / entry).read_text("utf-8")
                    dependency = re.search(r'"\./([^"]+)"', code)[1]
                    shell = (folder / "offline.js").read_text("utf-8")
                    files = json.loads(shell.split("const files=", 1)[1].rstrip(";"))
                    self.assertNotIn("toaudio-share.jpg", files)
                    converter = next(f for f in files if f.startswith("conversion.") and f.endswith(".html"))
                    self.assertIn(dependency, (folder / converter).read_text("utf-8"))
                    self.assertIn(entry, files)
                    for icon in ("favicon.ico", "favicon.svg"):
                        self.assertIn(icon, files)
                        self.assertEqual((folder / icon).read_bytes(), icon.encode())
                    self.assertIn(dependency, files)
                    self.assertTrue((folder / dependency).exists())
                    return entry, dependency

                first = read_release()
                (browser / "toaudio-share.jpg").write_bytes(b"smaller share card")
                self.assertEqual(first, read_release())
                (browser / "voice.mjs").write_text("export const speed = 2;", "utf-8")
                second = read_release()
                self.assertNotEqual(first[0], second[0])
                self.assertNotEqual(first[1], second[1])
                self.assertFalse((root / "dist" / first[0]).exists())
                self.assertFalse((root / "dist" / "studio.mjs").exists())
