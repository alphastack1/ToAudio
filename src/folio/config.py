import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def data_home():
    base = (
        Path(os.getenv("LOCALAPPDATA", Path.home() / ".local" / "share")) / "FolioAudio"
    )
    return Path(os.getenv("FOLIO_DATA", base))


def model_root():
    return Path(os.getenv("FOLIO_MODELS", ROOT / "models"))


def ffmpeg():
    if os.getenv("FOLIO_FFMPEG"):
        return os.environ["FOLIO_FFMPEG"]
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()
