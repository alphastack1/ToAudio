"""Install the portable checkout into a user-selected folder, preserving existing files."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKIP = {
    ".git",
    ".venv",
    "temp-space",
    "__pycache__",
    ".ruff_cache",
    ".pytest_cache",
    "dist",
    "build",
    "jobs",
}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").digest()


def copy_history(destination):
    """Copy the checked-in history and local LFS objects without changing user files."""
    if not (ROOT / ".git").exists() or (destination / ".git").exists():
        return
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        clone = Path(tmp) / "checkout"
        subprocess.run(
            ["git", "init", "--quiet", "--initial-branch=main", str(clone)], check=True
        )

        def git(*args):
            return subprocess.run(
                ["git", "-C", str(clone), *args], capture_output=True, check=True
            ).stdout

        revision = subprocess.check_output(
            ["git", "-C", str(ROOT), "rev-parse", "HEAD"]
        ).strip()
        # Transfer revision history locally. The large weight blobs live separately in LFS.
        with tempfile.TemporaryFile() as pack:
            subprocess.run(
                ["git", "-C", str(ROOT), "pack-objects", "--stdout", "--revs"],
                input=revision + b"\n",
                stdout=pack,
                check=True,
            )
            pack.seek(0)
            subprocess.run(
                ["git", "-C", str(clone), "index-pack", "--stdin"],
                stdin=pack,
                stdout=subprocess.DEVNULL,
                check=True,
            )
        git("update-ref", "refs/heads/main", revision.decode("ascii"))
        git("read-tree", "HEAD")
        git("lfs", "install", "--local")
        for entry in json.loads((ROOT / "models/manifest.json").read_text("utf-8"))[
            "artifacts"
        ]:
            sha = entry["sha256"]
            obj = clone / ".git/lfs/objects" / sha[:2] / sha[2:4] / sha
            obj.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(destination / "models" / entry["path"], obj)
        git("lfs", "fsck", "HEAD")
        (clone / ".git").rename(destination / ".git")


def source_files():
    """Choose the public project files without depending on a Git checkout."""
    root_files = (
        ".gitattributes", ".gitignore", "LICENSE", "LICENSE-MIT", "README.md", "run.py",
        "pyproject.toml", "netlify.toml", "Launch-Browser.cmd", "Launch.cmd", "Setup.cmd",
    )
    files = [ROOT / name for name in root_files]
    groups = {
        "browser": {".mjs", ".js", ".html", ".jpg", ".ico", ".svg"},
        "src": {".py", ".cs", ".js", ".css", ".html"},
        "scripts": {".py"},
        "tests": {".py", ".mjs"},
        "docs": {".md", ".jpg", ".png", ".svg"},
        "examples": {".md", ".pdf", ".mp3"},
    }
    for group, extensions in groups.items():
        for path in (ROOT / group).rglob("*"):
            if path.is_file() and path.suffix in extensions and not any(
                part.startswith(".") or part in SKIP for part in path.relative_to(ROOT).parts
            ):
                files.append(path)
    models = ROOT / "models"
    files.extend(models / name for name in ("manifest.json", "NOTICE.md", "APACHE-2.0.txt"))
    assets = json.loads((models / "manifest.json").read_text("utf-8"))["artifacts"]
    for item in assets:
        path = (models / item["path"]).resolve()
        if models.resolve() not in path.parents or not path.is_file() or path.stat().st_size != item["bytes"]:
            raise ValueError("Restore model backup before exporting: " + item["path"])
        files.append(path)
    return sorted(files)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("destination", type=Path)
    p.add_argument(
        "--share-jobs",
        action="store_true",
        help="Reuse this machine’s current audiobook shelf.",
    )
    p.add_argument(
        "--with-history",
        action="store_true",
        help="Copy the local Git history and verified LFS objects into a fresh repository.",
    )
    p.add_argument("--source-only", action="store_true", help="Copy the public source, examples, docs and model backups for a new repository.")
    args = p.parse_args()
    if args.source_only and (args.share_jobs or args.with_history):
        p.error("--source-only uses a clean shelf and fresh Git history.")
    dest = args.destination.resolve()
    if dest == ROOT or ROOT in dest.parents or dest in ROOT.parents:
        p.error("Choose a separate destination.")
    planned = []
    if args.source_only:
        if dest.exists() and any(dest.iterdir()):
            p.error("Choose an empty destination for the publishable source.")
        files = source_files()
    else:
        files = []
        for directory, subdirs, names in os.walk(ROOT):
            subdirs[:] = [
                d for d in subdirs if d not in SKIP and not d.endswith(".egg-info")
            ]
            files.extend(
                Path(directory) / n for n in names if not n.endswith((".pyc", ".part"))
            )
    for path in files:
        rel = path.relative_to(ROOT)
        target = dest / rel
        if target.exists():
            if (
                target.is_file()
                and target.stat().st_size == path.stat().st_size
                and digest(target) == digest(path)
            ):
                continue
            p.error("Existing file differs: " + str(target))
        planned.append((path, target))
    for source, target in planned:
        target.parent.mkdir(parents=True, exist_ok=True)
        with source.open("rb") as src, target.open("xb") as out:
            shutil.copyfileobj(src, out, 1024 * 1024)
    if args.with_history:
        copy_history(dest)
    if args.share_jobs:
        import sys

        sys.path.insert(0, str(ROOT))
        from run import configure

        configure()
        from folio.config import data_home

        settings = dest / "temp-space" / "local.json"
        if not settings.exists():
            settings.parent.mkdir(exist_ok=True)
            settings.write_text(
                json.dumps({"data": str(data_home().resolve())}), "utf-8"
            )
    print("Installed", len(planned), "files in", dest)


if __name__ == "__main__":
    main()
