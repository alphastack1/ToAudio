import os
import shutil
import subprocess
import tempfile
from pathlib import Path


def recognize(image):
    """Use a local OCR engine. Keep line boundaries for later normalization."""
    with tempfile.TemporaryDirectory() as d:
        file = Path(d) / "page.png"
        image.save(file)
        tess = shutil.which("tesseract")
        if tess:
            cmd = [tess, str(file), "stdout", "-l", "eng", "--psm", "3"]
        elif os.name == "nt":
            from .windows_ocr import executable

            try:
                cmd = [str(executable()), str(file)]
            except (OSError, subprocess.SubprocessError):
                return ""
        else:
            return ""
        try:
            result = subprocess.run(
                cmd,
                capture_output=True,
                timeout=40,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            return (
                result.stdout.decode("utf-8-sig", errors="replace").strip()
                if result.returncode == 0
                else ""
            )
        except (OSError, subprocess.TimeoutExpired):
            return ""
