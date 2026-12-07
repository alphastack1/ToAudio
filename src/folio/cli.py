import argparse
import time
import webbrowser
from pathlib import Path


def main():
    p = argparse.ArgumentParser(description="Folio Audio · local audiobook studio")
    sub = p.add_subparsers(dest="command")
    serve = sub.add_parser("serve")
    serve.add_argument("--port", type=int, default=7868)
    serve.add_argument("--open", action="store_true")
    render = sub.add_parser("render")
    render.add_argument("source")
    render.add_argument("--output", type=Path, required=True)
    render.add_argument("--voice", default="af_heart")
    render.add_argument("--speed", type=float, default=1.0)
    render.add_argument("--engine", choices=["kokoro", "compact"], default="kokoro")
    render.add_argument("--notes", action="store_true")
    render.add_argument("--no-ai", action="store_true")
    extract = sub.add_parser("inspect")
    extract.add_argument("source")
    extract.add_argument("--output", type=Path, required=True)
    extract.add_argument("--no-ai", action="store_true")
    args = p.parse_args()
    if args.command == "inspect":
        import json

        from .assist import Assistant
        from .importers.dispatch import read

        ai = Assistant(not args.no_ai)
        try:
            d = read(args.source, ai)
        finally:
            ai.close()
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(
            json.dumps(d.serialize(), ensure_ascii=False, indent=2), "utf-8"
        )
        return
    if args.command == "render":
        import shutil

        from .jobs import Studio, load

        studio = Studio()
        url = args.source.lower().startswith(("http://", "https://"))
        id = studio.create(
            None if url else args.source,
            args.source if url else None,
            args.voice,
            args.speed,
            args.notes,
            not args.no_ai,
            args.engine,
        )
        f = studio.folder(id)
        print("Job", id, flush=True)
        previous = None
        while True:
            s = load(f / "job.json")
            if s["stage"] != previous:
                print(s["stage"], flush=True)
                previous = s["stage"]
            if s["state"] == "done":
                break
            if s["state"] in {"error", "paused"}:
                raise SystemExit(s.get("error") or "Paused")
            time.sleep(0.75)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(f / "audiobook.m4b", args.output)
        return
    from .server import create_app

    port = getattr(args, "port", 7868)
    import json
    import urllib.request

    from werkzeug.serving import make_server

    url = f"http://127.0.0.1:{port}"
    http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with http.open(url + "/api/health", timeout=0.6) as response:
            running = json.load(response).get("service") == "folio-audio"
    except (OSError, ValueError, AttributeError):
        running = False
    if running:
        if getattr(args, "open", False):
            webbrowser.open(url)
        print("Folio is running at", url)
        return
    server = make_server("127.0.0.1", port, create_app(), threaded=True)
    print("Folio is running at", url, flush=True)
    if getattr(args, "open", False):
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
