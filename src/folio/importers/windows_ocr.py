"""Build the narrow Windows OCR bridge against the installed Windows metadata."""

import hashlib
import os
import subprocess
import tempfile
from pathlib import Path

from ..config import data_home


def executable():
    source = Path(__file__).resolve().parents[1] / "native" / "Ocr.cs"
    directory = data_home() / "tools"
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / (
        "ocr-" + hashlib.sha256(source.read_bytes()).hexdigest()[:12] + ".exe"
    )
    if target.is_file():
        return target
    windows = Path(os.environ["SystemRoot"])
    framework = windows / "Microsoft.NET" / "Framework64" / "v4.0.30319"
    metadata = windows / "System32" / "WinMetadata"
    refs = [
        framework / "System.Runtime.WindowsRuntime.dll",
        framework / "System.Runtime.dll",
        framework / "System.Runtime.InteropServices.WindowsRuntime.dll",
    ]
    refs += [
        metadata / ("Windows." + component + ".winmd")
        for component in ("Foundation", "Media", "Storage", "Graphics", "Globalization")
    ]
    with tempfile.TemporaryDirectory(dir=directory) as work:
        output = Path(work) / "ocr.exe"
        subprocess.run(
            [
                str(framework / "csc.exe"),
                "/nologo",
                "/target:exe",
                "/out:" + str(output),
                *["/r:" + str(p) for p in refs],
                str(source),
            ],
            check=True,
            capture_output=True,
            timeout=40,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        os.replace(output, target)
    return target
