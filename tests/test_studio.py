import io
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from folio.jobs import Studio, load
from folio.lease import claim
from folio.server import create_app
from folio.speech import RATE, Speaker


class ToneSpeaker:
    version = ("test", 1)
    calls = []
    cache_file = Speaker.cache_file

    def __init__(self, engine):
        pass

    def render(self, text, voice, speed, path):
        self.calls.append(text)
        with wave.open(str(path), "wb") as stream:
            stream.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            stream.writeframes(bytes(RATE // 4 * 2))


class WorkflowTests(unittest.TestCase):
    def test_public_workflow_and_edit_cache(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch("folio.jobs.Speaker", ToneSpeaker),
        ):
            folder = Path(tmp)
            app = create_app(folder)
            http = app.test_client()
            self.assertEqual(http.get("/").status_code, 200)
            self.assertEqual(http.get("/api/options").status_code, 200)
            auth = {"X-Folio": "studio"}
            self.assertEqual(http.post("/api/jobs").status_code, 403)
            response = http.post(
                "/api/jobs",
                headers=auth,
                data={
                    "file": (
                        io.BytesIO(
                            b"# Opening\n\nA short line.\n\n# Final\n\nLast line."
                        ),
                        "story.md",
                    ),
                    "ai": "false",
                },
            )
            self.assertEqual(response.status_code, 202)
            id = response.json["id"]
            studio = app.extensions["studio"]
            studio.pool.shutdown(wait=True)
            prefix = "/api/jobs/" + id
            status = http.get(prefix).json
            self.assertEqual(status["state"], "done", status)
            self.assertEqual(status["chapter_count"], 2)
            for kind in ("audio", "preview", "script", "text"):
                with http.get(prefix + "/files/" + kind) as r:
                    self.assertEqual(r.status_code, 200)
            with http.get(prefix + "/files/chapters") as r:
                with ZipFile(io.BytesIO(r.data)) as z:
                    self.assertEqual(
                        z.namelist(), ["001 - Opening.mp3", "002 - Final.mp3"]
                    )
            before = len(ToneSpeaker.calls)
            self.assertEqual(
                http.post(
                    prefix + "/edit",
                    headers=auth,
                    json={"chapter": 0, "block": 0, "text": "An edited line."},
                ).status_code,
                200,
            )
            self.assertEqual(http.get(prefix + "/files/audio").status_code, 404)
            self.assertFalse((studio.folder(id) / "chapters.zip").exists())
            restarted = Studio(folder)
            restarted.start(id)
            restarted.pool.shutdown(wait=True)
            self.assertEqual(load(restarted.folder(id) / "job.json")["state"], "done")
            self.assertEqual(ToneSpeaker.calls[before:], ["An edited line."])

    def test_new_instance_leaves_running_job_intact(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            studio = Studio(base)
            src = base / "story.txt"
            src.write_text("A short source.")
            id = studio.create(file=src, start=False)
            folder = studio.folder(id)
            studio.update(id, state="working")
            with claim(folder) as acquired:
                self.assertTrue(acquired)
                Studio(base)
                self.assertEqual(load(folder / "job.json")["state"], "working")
            Studio(base)
            self.assertEqual(load(folder / "job.json")["state"], "paused")
