"""Build the static site. Only explicitly selected frontend files enter the publish folder."""

import argparse
import errno
import functools
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import re
from pathlib import Path
import shutil
import socket
import webbrowser
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / "dist" / "browser"
SHARED = ROOT / "src" / "folio" / "web"


def build(local=False):
    PUBLIC.mkdir(parents=True, exist_ok=True)
    icons = ("favicon.ico", "favicon.svg")
    public_assets = (*icons, "toaudio-share.jpg")
    for name in public_assets:
        shutil.copyfile(ROOT / "browser" / name, PUBLIC / name)
    files = []
    for path in [*sorted((ROOT / "browser").glob("*.mjs")), ROOT / "browser/conversion.html"]:
        shutil.copyfile(path, PUBLIC / path.name)
        files.append(path.name)
    for name in ("studio.css", "theme.js"):
        shutil.copyfile(SHARED / name, PUBLIC / name)
        files.append(name)
    html = (ROOT / "browser" / "index.html").read_text("utf-8")
    (PUBLIC / "index.html").write_text(html, "utf-8")
    files.append("index.html")
    template = (ROOT / "browser" / "offline.js").read_text("utf-8")
    version = hashlib.sha256(
        Path(__file__).read_bytes() + template.encode() +
        b"".join((PUBLIC / f).read_bytes() for f in [*files, *icons])
    ).hexdigest()[:12]
    # All entry points, transitive imports and worker URLs belong to one release.
    # Old offline workers cannot mistake these URLs for their cached modules.
    renamed = {
        f: f"{Path(f).stem}.{version}{Path(f).suffix}"
        for f in files if f != "index.html"
    }
    dependencies = re.compile(r"(?<=\./)(?:" + "|".join(map(re.escape, renamed)) + r""")(?=['"]|$)""")
    for name, versioned in renamed.items():
        code = (PUBLIC / name).read_text("utf-8")
        (PUBLIC / versioned).write_text(dependencies.sub(lambda m: renamed[m[0]], code), "utf-8")
    html = dependencies.sub(lambda m: renamed[m[0]], html)
    html = html.replace("</head>", f'<meta name="toaudio-build" content="{version}"></head>')
    (PUBLIC / "index.html").write_text(html, "utf-8")
    shell = [*renamed.values(), *icons, "index.html"]
    worker = template.replace('"__VERSION__"', json.dumps(version)).replace('"__FILES__"', json.dumps(shell))
    (PUBLIC / "offline.js").write_text(worker, "utf-8")
    # Local packages stay in a separate, ignored preview tree, outside the publish folder.
    if local:
        preview = ROOT / "temp-space/browser-preview"
        preview.mkdir(parents=True, exist_ok=True)
        for name in [*files, *renamed.values(), "offline.js", *public_assets]:
            shutil.copyfile(PUBLIC / name, preview / name)
    # Local diagnostics can import the unversioned modules. Deploy only
    # the current release and discard older generated versions.
    for name in renamed:
        (PUBLIC / name).unlink()
    current = set(shell)
    for path in PUBLIC.iterdir():
        match = re.fullmatch(r"(.+)\.([0-9a-f]{12})(\.(?:mjs|css|js|html))", path.name)
        if match and path.is_file() and path.name not in current:
            path.unlink()
    return preview if local else PUBLIC


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--serve", action="store_true")
    p.add_argument("--open", action="store_true")
    p.add_argument("--port", type=int, default=7870)
    a = p.parse_args()
    folder = build(a.serve)
    print("Static site:", folder, flush=True)
    if a.serve:

        class Handler(SimpleHTTPRequestHandler):
            def end_headers(self):
                if self.path.split("?", 1)[0] in ["/", "/index.html", "/offline.js"]:
                    self.send_header("Cache-Control", "no-cache")
                self.send_header("Cross-Origin-Opener-Policy", "same-origin")
                self.send_header("Cross-Origin-Embedder-Policy", "credentialless")
                super().end_headers()

            extensions_map = {
                **SimpleHTTPRequestHandler.extensions_map,
                ".mjs": "text/javascript",
                ".wasm": "application/wasm",
            }

        class StudioServer(ThreadingHTTPServer):
            # Windows SO_REUSEADDR can let two studios listen on the same port.
            allow_reuse_address = not hasattr(socket, "SO_EXCLUSIVEADDRUSE")

            def server_bind(self):
                if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                    self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                super().server_bind()

        url = f"http://127.0.0.1:{a.port}/"
        try:
            server = StudioServer(
                ("127.0.0.1", a.port), functools.partial(Handler, directory=str(folder))
            )
        except OSError as exc:
            if exc.errno != errno.EADDRINUSE and getattr(exc, "winerror", None) not in (10048, 10013):
                raise
            # Launching twice should open the current studio on the same origin
            # so that the browser can reuse its model cache.
            try:
                with urlopen(url + "index.html", timeout=3) as response:
                    current = response.read(256_000)
            except OSError:
                raise exc
            if current != (folder / "index.html").read_bytes():
                raise RuntimeError(f"Another application is using port {a.port}.") from exc
            print(f"Studio already running at {url}", flush=True)
            if a.open:
                webbrowser.open(url)
            return
        with server:
            print(url, flush=True)
            if a.open:
                webbrowser.open(url)
            server.serve_forever()


if __name__ == "__main__":
    main()
