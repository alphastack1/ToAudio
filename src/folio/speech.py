"""A warm ONNX session serves an entire book. Audio caches are per utterance."""

import hashlib
import json
import os
import re
import wave

import numpy as np

from .config import model_root

VOICES = {
    "af_heart": "Heart · American",
    "bf_emma": "Emma · British",
    "bm_george": "George · British",
    "am_michael": "Michael · American",
}
RATE = 24000


def chunks(text, limit=305):
    current = ""
    for word in text.split():
        if len(word) > limit:
            raise ValueError(
                "Unbroken text exceeds the speech limit. Edit this passage before narration."
            )
        if current and len(current) + len(word) + 1 > limit:
            # Prefer a clause ending in the latter half. No word is divided.
            endings = list(re.finditer(r'[.!?;:,][”"\']?\s+', current))
            if endings and endings[-1].end() > limit // 2:
                cut = endings[-1].end()
                yield current[:cut].strip()
                current = current[cut:].strip()
            else:
                yield current
                current = ""
            if current and len(current) + len(word) + 1 > limit:
                yield current
                current = ""
        current = (current + " " + word).strip()
    if current:
        yield current


class Speaker:
    def __init__(self, engine="kokoro", threads=4):
        import onnxruntime as ort
        from kokoro_onnx import Kokoro

        folder = model_root() / "kokoro"
        model = folder / (
            "kokoro-int8.onnx" if engine == "compact" else "kokoro-v1.0.onnx"
        )
        if not model.is_file() or model.stat().st_size < 1_000_000:
            raise ValueError(
                "Speech weights are missing. Run the model restore command or git lfs pull."
            )
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        self.k = Kokoro.from_session(
            ort.InferenceSession(
                str(model), sess_options=opts, providers=["CPUExecutionProvider"]
            ),
            str(folder / "voices-v1.0.bin"),
        )
        self.version = (
            engine,
            model.stat().st_size,
            (folder / "voices-v1.0.bin").stat().st_size,
            "v2",
        )

    def render(self, text, voice, speed, path):
        samples, rate = self.k.create(
            text,
            voice=voice,
            speed=speed,
            lang="en-gb" if voice.startswith("b") else "en-us",
        )
        if rate != RATE or not samples.size or not np.isfinite(samples).all():
            raise ValueError("Speech engine returned invalid audio.")
        pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2")
        with wave.open(str(path), "wb") as wav:
            wav.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            wav.writeframes(pcm.tobytes())

    def cache_file(self, text, voice, speed, folder):
        tag = hashlib.sha256(
            json.dumps([self.version, text, voice, speed]).encode()
        ).hexdigest()
        path = folder / (tag + ".wav")
        if not path.is_file():
            tmp = path.with_suffix(".part")
            self.render(text, voice, speed, tmp)
            os.replace(tmp, path)
        return path
