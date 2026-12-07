"""Keep two app or CLI processes from rendering the same job concurrently."""

import os
from contextlib import contextmanager


@contextmanager
def claim(folder):
    handle = (folder / "worker.lock").open("a+b")
    try:
        handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
            return
        yield True
    finally:
        handle.close()
