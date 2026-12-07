"""Stream PCM and encode once, with chapter offsets measured in actual samples."""

import os
import subprocess
import wave

from .config import ffmpeg
from .speech import RATE


def pcm_stream(path):
    w = wave.open(str(path), "wb")
    w.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
    return w


def append_clip(target, clip):
    with wave.open(str(clip), "rb") as src:
        n = src.getnframes()
        while data := src.readframes(32768):
            target.writeframesraw(data)
    return n


def escape(t):
    return (
        t.replace("\\", "\\\\")
        .replace("=", "\\=")
        .replace(";", "\\;")
        .replace("#", "\\#")
        .replace("\n", " ")
    )


def export_m4b(folder, chapters, title, author):
    meta = [";FFMETADATA1", "title=" + escape(title), "artist=" + escape(author)]
    pos = 0
    lines = []
    for i, (name, n) in enumerate(chapters):
        lines.append(f"file 'chapter-{i + 1:04}.wav'")
        meta.extend(
            [
                "[CHAPTER]",
                f"TIMEBASE=1/{RATE}",
                f"START={pos}",
                f"END={pos + n}",
                "title=" + escape(name),
            ]
        )
        pos += n
    (folder / "chapters.ffmeta").write_text("\n".join(meta) + "\n", "utf-8")
    (folder / "chapters.concat").write_text("\n".join(lines) + "\n", "utf-8")
    cmd = [
        ffmpeg(),
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-y",
        "-f",
        "concat",
        "-safe",
        "1",
        "-i",
        "chapters.concat",
        "-f",
        "ffmetadata",
        "-i",
        "chapters.ffmeta",
        "-map",
        "0:a",
        "-map_metadata",
        "1",
        "-map_chapters",
        "1",
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        "-movflags",
        "+faststart",
        "-f",
        "ipod",
        "export.part",
    ]
    if (folder / "cover.jpg").is_file():
        i = cmd.index("-map")
        cmd[i:i] = ["-i", "cover.jpg"]
        i = cmd.index("-map_metadata")
        cmd[i:i] = [
            "-map",
            "2:v:0",
            "-c:v",
            "mjpeg",
            "-disposition:v:0",
            "attached_pic",
        ]
    subprocess.run(
        cmd,
        cwd=folder,
        check=True,
        capture_output=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    os.replace(folder / "export.part", folder / "audiobook.m4b")


def chapter_download(folder, titles):
    import re
    import tempfile
    import zipfile

    destination = folder / "chapters.zip"
    if destination.is_file():
        return destination
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        from pathlib import Path

        work = Path(temp)
        with zipfile.ZipFile(work / "chapters.zip", "w") as bundle:
            for idx, title in enumerate(titles, 1):
                name = (
                    re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", title).strip()[:85]
                    or "Chapter"
                )
                mp3 = work / "chapter.mp3"
                subprocess.run(
                    [
                        ffmpeg(),
                        "-nostdin",
                        "-hide_banner",
                        "-loglevel",
                        "error",
                        "-y",
                        "-i",
                        str(folder / f"chapter-{idx:04}.wav"),
                        "-c:a",
                        "libmp3lame",
                        "-q:a",
                        "4",
                        "-metadata",
                        "title=" + title,
                        "-metadata",
                        f"track={idx}",
                        str(mp3),
                    ],
                    check=True,
                    capture_output=True,
                )
                bundle.write(mp3, f"{idx:03} - {name}.mp3")
        os.replace(work / "chapters.zip", destination)
    return destination
