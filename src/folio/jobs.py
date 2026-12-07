"""Single hardware queue, durable job records, and restartable synthesis."""

import json
import os
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .assist import Assistant
from .config import data_home
from .document import Document
from .export import append_clip, export_m4b, pcm_stream
from .importers.dispatch import read
from .lease import claim
from .speech import RATE, VOICES, Speaker, chunks


def write_json(path, value):
    tmp = path.with_name(path.name + "." + uuid.uuid4().hex + ".part")
    tmp.write_text(json.dumps(value, ensure_ascii=False), "utf-8")
    os.replace(tmp, path)


def load(path):
    return json.loads(path.read_text("utf-8"))


class Studio:
    def __init__(self, base=None):
        self.base = Path(base or data_home() / "jobs")
        self.base.mkdir(parents=True, exist_ok=True)
        self.pool = ThreadPoolExecutor(1, thread_name_prefix="folio")
        self.lock = threading.RLock()
        self.active = {}
        self.speaker = None
        self.engine = None
        for f in self.base.glob("*/job.json"):
            with claim(f.parent) as available:
                if available:
                    s = load(f)
                    if s["state"] in ("working", "queued"):
                        s.update(state="paused", stage="Ready to resume")
                        write_json(f, s)

    def folder(self, id):
        if (
            not isinstance(id, str)
            or len(id) != 32
            or any(c not in "0123456789abcdef" for c in id)
        ):
            raise ValueError("Invalid job.")
        return self.base / id

    def create(
        self,
        file=None,
        url=None,
        voice="af_heart",
        speed=1.0,
        notes=False,
        ai=True,
        engine="kokoro",
        start=True,
    ):
        if (
            voice not in VOICES
            or not 0.6 <= float(speed) <= 1.6
            or engine not in {"kokoro", "compact"}
        ):
            raise ValueError("Unsupported voice or speed.")
        id = uuid.uuid4().hex
        folder = self.folder(id)
        folder.mkdir()
        try:
            if file:
                from shutil import copyfile

                from .importers.dispatch import FORMATS

                filename = Path(
                    file.filename if hasattr(file, "filename") else file
                ).name
                if Path(filename).suffix.lower() not in FORMATS:
                    raise ValueError("Unsupported file type.")
                dst = folder / ("source" + Path(filename).suffix.lower())
                if hasattr(file, "save"):
                    file.save(dst)
                else:
                    copyfile(file, dst)
            elif url and url.lower().startswith(("http://", "https://")):
                filename = url
            else:
                raise ValueError("Choose a document or enter an article URL.")
            write_json(
                folder / "job.json",
                dict(
                    id=id,
                    title=filename,
                    source_name=filename,
                    url=url,
                    voice=voice,
                    speed=float(speed),
                    notes=notes,
                    ai=ai,
                    engine=engine,
                    state="paused",
                    stage="Ready",
                    percent=0,
                    created=time.time(),
                    warnings=[],
                    preview=False,
                ),
            )
        except Exception:
            import shutil

            shutil.rmtree(folder)
            raise
        if start:
            self.start(id)
        return id

    def update(self, id, **fields):
        with self.lock:
            path = self.folder(id) / "job.json"
            s = load(path)
            s.update(fields)
            write_json(path, s)

    def start(self, id):
        with self.lock:
            if id in self.active:
                return
            lease = claim(self.folder(id))
            if not lease.__enter__():
                lease.__exit__(None, None, None)
                return
            ev = threading.Event()
            self.active[id] = ev
            try:
                self.update(id, state="queued", stage="In queue", error="")
                self.pool.submit(self._task, id, ev, lease)
            except Exception:
                self.active.pop(id, None)
                lease.__exit__(None, None, None)
                raise

    def pause(self, id):
        with self.lock:
            if id in self.active:
                self.active[id].set()

    def _task(self, id, stop, lease):
        try:
            self._run(id, stop)
        except InterruptedError:
            self.update(id, state="paused", stage="Paused")
        except Exception as exc:
            self.update(id, state="error", stage="Needs attention", error=str(exc))
        finally:
            with self.lock:
                self.active.pop(id, None)
                lease.__exit__(None, None, None)

    def _run(self, id, stop):
        def checkpoint():
            if stop.is_set():
                raise InterruptedError()

        checkpoint()
        folder = self.folder(id)
        s = load(folder / "job.json")
        script = folder / "script.json"
        self.update(id, state="working", stage="Reading source", percent=1)
        if script.is_file():
            doc = Document.restore(load(script))
        else:
            ai = Assistant(s["ai"])
            try:
                doc = read(s["url"] or next(folder.glob("source.*")), ai, s["notes"])
            finally:
                ai.close()
            if not s["url"] and doc.title == "source":
                doc.title = Path(s["source_name"]).stem
                if doc.chapters and doc.chapters[0].title == "source":
                    doc.chapters[0].title = doc.title
            write_json(script, doc.serialize())
        (folder / "transcript.txt").write_text(doc.transcript(), "utf-8")
        self.update(
            id,
            title=doc.title,
            warnings=doc.warnings,
            metrics=doc.metrics,
            stage="Loading narrator",
            percent=7,
        )
        checkpoint()
        if self.engine != s["engine"] or self.speaker is None:
            self.speaker = Speaker(s["engine"])
            self.engine = s["engine"]
        cache = folder / "audio-cache"
        cache.mkdir(exist_ok=True)
        from .direction import units
        work=[(ch.title,units(ch,chunks)) for ch in doc.chapters]
        total = sum(len(v) for _, v in work)
        done = 0
        chapters = []
        audio_samples = 0
        started = time.perf_counter()
        for idx, (name, units) in enumerate(work, 1):
            stage = f"Reading {idx} of {len(work)} · {name}"
            frames = 0
            with pcm_stream(folder / f"chapter-{idx:04}.wav") as wav:
                for text, pause, tempo in units:
                    checkpoint()
                    clip = self.speaker.cache_file(text, s["voice"], round(s["speed"]*tempo,3), cache)
                    frames += append_clip(wav, clip)
                    gap = int(RATE * pause)
                    wav.writeframesraw(b"\0\0" * gap)
                    frames += gap
                    done += 1
                    if done == min(3, total):
                        temp = folder / "preview.part"
                        with pcm_stream(temp) as sample:
                            for p, pause, tempo in work[0][1][: min(3, len(work[0][1]))]:
                                append_clip(
                                    sample,
                                    self.speaker.cache_file(
                                        p, s["voice"], round(s["speed"]*tempo,3), cache
                                    ),
                                )
                                sample.writeframesraw(b"\0\0" * int(RATE*pause))
                        os.replace(temp, folder / "preview.wav")
                        self.update(id, preview=True)
                    self.update(
                        id,
                        stage=stage,
                        percent=round(8 + 88 * done / max(total, 1), 1),
                        done=done,
                        total=total,
                    )
            chapters.append((name, frames))
            audio_samples += frames
        checkpoint()
        self.update(id, stage="Writing chaptered audiobook", percent=98)
        source = folder / "source.pdf"
        if source.is_file():
            from .importers.pdf import cover

            cover(source, folder / "cover.jpg")
        export_m4b(folder, chapters, doc.title, doc.author)
        self.update(
            id,
            state="done",
            stage="Ready to listen",
            percent=100,
            seconds=round(audio_samples / RATE, 2),
            render_seconds=round(time.perf_counter() - started, 2),
            chapter_count=len(chapters),
        )

    def edit(self, id, value):
        with self.lock, claim(self.folder(id)) as available:
            if not available or id in self.active:
                raise ValueError("Pause the job before editing.")
            folder = self.folder(id)
            doc = Document.restore(load(folder / "script.json"))
            if (
                not isinstance(value, dict)
                or not isinstance(value.get("text"), str)
                or type(value.get("chapter")) is not int
                or type(value.get("block")) is not int
            ):
                raise ValueError("Invalid passage.")
            chapter = value["chapter"]
            block = value["block"]
            if not 0 <= chapter < len(doc.chapters) or not 0 <= block < len(
                doc.chapters[chapter].blocks
            ):
                raise ValueError("Invalid passage.")
            text = value["text"].strip()
            if not text or len(text) > 30000:
                raise ValueError("Enter a passage of up to 30,000 characters.")
            doc.chapters[chapter].blocks[block].text = text
            write_json(folder / "script.json", doc.serialize())
            (folder / "transcript.txt").write_text(doc.transcript(), "utf-8")
            (folder / "chapters.zip").unlink(missing_ok=True)
            (folder / "audiobook.m4b").unlink(missing_ok=True)
            (folder / "preview.wav").unlink(missing_ok=True)
            self.update(
                id,
                state="paused",
                stage="Script edited · ready to render",
                preview=False,
                percent=0,
            )
