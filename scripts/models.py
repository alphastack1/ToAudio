"""Verify offline assets, recover them from their publishers, or mirror them privately."""

import argparse
import hashlib
import json
import os
import shutil
import sys
import tempfile
import urllib.request
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "models"
CATALOG = json.loads((MODELS / "manifest.json").read_text("utf-8"))


def matches(path, entry):
    if not path.is_file() or path.stat().st_size != entry["bytes"]:
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == entry["sha256"]


def download(entry, destination):
    with (
        urllib.request.urlopen(entry["url"], timeout=45) as src,
        destination.open("wb") as out,
    ):
        shutil.copyfileobj(src, out, 1024 * 1024)
    if not matches(destination, entry):
        raise ValueError("Download failed integrity check for " + destination.name)


def restore(entry):
    path = MODELS / entry["path"]
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        output = Path(tmp) / path.name
        if "derive" in entry:
            from onnxruntime.quantization import QuantType, quantize_dynamic

            quantize_dynamic(
                str(MODELS / entry["derive"]),
                str(output),
                weight_type=QuantType.QInt8,
                op_types_to_quantize=["MatMul", "Gemm", "LSTM"],
            )
        else:
            download(entry, output)
        if not matches(output, entry):
            raise ValueError(
                "Could not reproduce "
                + path.name
                + ". Use Git LFS for the exact binary."
            )
        os.replace(output, path)


def runtime(backend):
    destination = ROOT / "runtime"
    destination.mkdir(exist_ok=True)
    keys = ["windows-" + backend] + (["cuda-runtime"] if backend == "cuda" else [])
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        tmp = Path(temp)
        staging = tmp / "files"
        staging.mkdir()
        for key in keys:
            archive = tmp / "assets.zip"
            download(CATALOG["runtime"][key], archive)
            with ZipFile(archive) as z:
                for name in z.namelist():
                    leaf = Path(name).name
                    if leaf.lower() == "llama-server.exe" or leaf.lower().endswith(
                        ".dll"
                    ):
                        with z.open(name) as src, (staging / leaf).open("wb") as dst:
                            shutil.copyfileobj(src, dst)
        if not (staging / "llama-server.exe").exists():
            raise ValueError("Runtime missing server.")
        for f in staging.iterdir():
            os.replace(f, destination / f.name)


def mirror(owner):
    from huggingface_hub import CommitOperationAdd, HfApi
    from huggingface_hub.errors import RepositoryNotFoundError

    api = HfApi(endpoint="https://huggingface.co")
    who = api.whoami()["name"]
    if who.casefold() != owner.casefold():
        raise ValueError("The signed-in account differs from the requested owner.")
    artifacts = CATALOG["artifacts"]
    for entry in artifacts:
        if not matches(MODELS / entry["path"], entry):
            raise ValueError("Verify local model backups before mirroring.")
    by_hash = {}
    for repo in api.list_models(author=who, token=True):
        info = api.model_info(repo.id, files_metadata=True, token=True)
        for f in info.siblings:
            if f.lfs:
                by_hash[f.lfs.sha256] = (repo.id, info.sha, f.rfilename)
    missing = [a for a in artifacts if a["sha256"] not in by_hash]
    if missing:
        repo = who + "/folio-audio-models"
        try:
            info = api.model_info(repo, files_metadata=True, token=True)
        except RepositoryNotFoundError:
            api.create_repo(repo, private=True, repo_type="model", exist_ok=False)
            info = api.model_info(repo, files_metadata=True, token=True)
        if not info.private:
            raise ValueError("The model backup destination must be private.")
        original = {f.rfilename: f for f in info.siblings}
        operations = []
        for entry in missing:
            p = entry["path"]
            if p in original:
                raise ValueError("Existing remote file has different contents: " + p)
            operations.append(
                CommitOperationAdd(path_in_repo=p, path_or_fileobj=str(MODELS / p))
            )
        for name in ("APACHE-2.0.txt", "NOTICE.md", "manifest.json"):
            if name not in original:
                operations.append(
                    CommitOperationAdd(
                        path_in_repo=name, path_or_fileobj=str(MODELS / name)
                    )
                )
        result = api.create_commit(
            repo,
            operations=operations,
            parent_commit=info.sha,
            commit_message="Back up verified audiobook model weights and notices",
        )
        check = api.model_info(
            repo, revision=result.oid, files_metadata=True, token=True
        )
        verified = {f.rfilename: f.lfs.sha256 for f in check.siblings if f.lfs}
        for entry in missing:
            if verified.get(entry["path"]) != entry["sha256"]:
                raise ValueError("Remote verification failed.")
            by_hash[entry["sha256"]] = (repo, result.oid, entry["path"])
    for a in artifacts:
        repo, revision, name = by_hash[a["sha256"]]
        print(
            a["path"],
            "https://huggingface.co/" + repo + "/resolve/" + revision + "/" + name,
        )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("verify")
    sub.add_parser("restore")
    sub.add_parser("runtime").add_argument("backend", choices=["cpu", "cuda", "vulkan"])
    sub.add_parser("mirror").add_argument("--owner", required=True)
    args = p.parse_args()
    if args.command == "mirror":
        return mirror(args.owner)
    if args.command == "runtime":
        return runtime(args.backend)
    failed = []
    for row in CATALOG["artifacts"]:
        path = MODELS / row["path"]
        if args.command == "restore" and not matches(path, row):
            restore(row)
        ok = matches(path, row)
        print("OK" if ok else "MISSING OR CHANGED", row["path"])
        if not ok:
            failed.append(path.name)
    if failed:
        raise ValueError("Use git lfs pull or run restore.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, ImportError) as error:
        sys.exit(str(error))
