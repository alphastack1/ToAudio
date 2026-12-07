"""Render the same English passage for a listening and speed comparison."""

import argparse
import sys
import time
import wave
from pathlib import Path

TEXT = "At the edge of the river, Mara stopped to listen. The last train had crossed the bridge at seven thirty. In the sudden quiet, she could hear the rain again."
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("engine", choices=["kokoro", "compact", "kitten"])
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--text", default=TEXT)
    args = p.parse_args()
    from run import configure

    configure()
    args.output.mkdir(parents=True, exist_ok=True)
    start = time.perf_counter()
    if args.engine == "kitten":
        import soundfile
        from kittentts import KittenTTS

        model = KittenTTS("KittenML/kitten-tts-nano-0.8-int8")

        def render(path):
            soundfile.write(path, model.generate(args.text, voice="Jasper"), 24000)
    else:
        from folio.speech import Speaker

        model = Speaker(args.engine)

        def render(path):
            model.render(args.text, "af_heart", 1.0, path)

    print("Load seconds", round(time.perf_counter() - start, 3))
    for run in ("cold", "warm"):
        file = args.output / (args.engine + "-" + run + ".wav")
        start = time.perf_counter()
        render(file)
        elapsed = time.perf_counter() - start
        with wave.open(str(file)) as wav:
            duration = wav.getnframes() / wav.getframerate()
        print(
            run,
            "audio seconds",
            round(duration, 2),
            "render seconds",
            round(elapsed, 2),
            "times real time",
            round(duration / elapsed, 2),
        )


if __name__ == "__main__":
    main()
