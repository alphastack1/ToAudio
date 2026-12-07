import os
from pathlib import Path
from urllib.parse import urlsplit

from flask import Flask, abort, jsonify, request, send_file

from .config import model_root
from .export import chapter_download
from .jobs import Studio, load
from .speech import VOICES


def create_app(base=None):
    assets = Path(__file__).parent / "web"
    app = Flask(__name__, static_folder=str(assets), static_url_path="/assets")
    app.config["MAX_CONTENT_LENGTH"] = 128 * 1024**2
    studio = Studio(base)
    app.extensions["studio"] = studio

    @app.before_request
    def local_only():
        if request.host.split(":")[0].lower() not in {"localhost", "127.0.0.1"}:
            abort(403)
        if request.method == "POST":
            if request.headers.get("X-Folio") != "studio":
                abort(403)
            if (
                request.headers.get("Origin")
                and urlsplit(request.headers["Origin"]).netloc != request.host
            ):
                abort(403)

    @app.after_request
    def headers(r):
        r.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
        )
        r.headers["X-Content-Type-Options"] = "nosniff"
        return r

    @app.errorhandler(ValueError)
    def invalid(e):
        return jsonify(error=str(e)), 400

    @app.errorhandler(FileNotFoundError)
    def missing(e):
        return jsonify(error="This job or output does not exist yet."), 404

    @app.errorhandler(413)
    def too_large(e):
        return jsonify(error="Choose a file smaller than 128 MB."), 413

    @app.get("/")
    def index():
        return send_file(assets / "index.html")

    @app.get("/api/health")
    def health():
        return jsonify(service="folio-audio")

    @app.get("/api/options")
    def options():
        return jsonify(
            voices=VOICES, compact=(model_root() / "kokoro/kokoro-int8.onnx").is_file()
        )

    @app.get("/api/jobs")
    def listing():
        records = [load(p) for p in studio.base.glob("*/job.json")]
        return jsonify(sorted(records, key=lambda s: s["created"], reverse=True)[:100])

    @app.post("/api/jobs")
    def create():
        f = request.files.get("file")
        r = request.form
        if f and r.get("url"):
            raise ValueError("Choose a file or a URL.")
        id = studio.create(
            f,
            r.get("url") or None,
            r.get("voice", "af_heart"),
            float(r.get("speed", 1)),
            r.get("notes") == "true",
            r.get("ai", "true") == "true",
            r.get("engine", "kokoro"),
        )
        return jsonify(id=id), 202

    @app.get("/api/jobs/<id>")
    def status(id):
        return jsonify(load(studio.folder(id) / "job.json"))

    @app.post("/api/jobs/<id>/<action>")
    def control(id, action):
        folder = studio.folder(id)
        if not (folder / "job.json").exists():
            abort(404)
        if action == "pause":
            studio.pause(id)
        elif action == "resume":
            studio.start(id)
        elif action == "folder" and os.name == "nt":
            os.startfile(str(folder))
        elif action == "edit":
            studio.edit(id, request.get_json())
        else:
            abort(404)
        return jsonify(ok=True)

    @app.get("/api/jobs/<id>/page/<int:number>")
    def source_page(id, number):
        import io

        import pypdfium2

        path = studio.folder(id) / "source.pdf"
        if not path.is_file() or number < 1:
            abort(404)
        with pypdfium2.PdfDocument(path) as pdf:
            if number > len(pdf):
                abort(404)
            page = pdf[number - 1]
            width, height = page.get_size()
            bitmap = page.render(scale=min(2.0, 1200 / max(width, height)))
            try:
                out = io.BytesIO()
                bitmap.to_pil().convert("RGB").save(out, "JPEG", quality=86)
            finally:
                bitmap.close()
                page.close()
        out.seek(0)
        return send_file(out, mimetype="image/jpeg")

    @app.get("/api/jobs/<id>/files/<kind>")
    def output(id, kind):
        folder = studio.folder(id)
        s = load(folder / "job.json")
        files = {
            "audio": ("audiobook.m4b", "audio/mp4"),
            "preview": ("preview.wav", "audio/wav"),
            "text": ("transcript.txt", "text/plain"),
            "script": ("script.json", "application/json"),
        }
        if kind == "chapters" and s["state"] == "done":
            with studio.lock:
                chapter_download(
                    folder,
                    [ch["title"] for ch in load(folder / "script.json")["chapters"]],
                )
            files["chapters"] = ("chapters.zip", "application/zip")
        if kind not in files or kind == "audio" and s["state"] != "done":
            abort(404)
        name, mime = files[kind]
        title = (
            "".join(c for c in s["title"] if c.isalnum() or c in " -_")[:100]
            or "Audiobook"
        )
        return send_file(
            folder / name,
            mimetype=mime,
            as_attachment=request.args.get("save") == "1",
            download_name=title + Path(name).suffix,
            conditional=True,
        )

    return app
