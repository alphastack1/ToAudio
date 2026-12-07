"""Bounded, optional local model calls. The model may select text, never rewrite prose."""

import base64
import hashlib
import io
import json
import os
import shutil
import socket
import subprocess
import time
import urllib.request
from contextlib import suppress

from .config import ROOT, data_home, model_root


class Assistant:
    def __init__(self, enabled=True):
        self.enabled = enabled
        self.endpoint = None
        self.process = None
        self.error = None
        self.cache = data_home() / "vision-cache"
        self.stats = {
            "ai_calls": 0,
            "ai_cache_hits": 0,
            "generated_tokens": 0,
            "generation_seconds": 0.0,
        }
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def start(self):
        if self.endpoint:
            return
        if self.error:
            raise RuntimeError(self.error)
        folder = model_root() / "bonsai"
        exe = (
            os.getenv("FOLIO_LLAMA")
            or next(
                (
                    str(p)
                    for p in [
                        ROOT / "runtime" / "llama-server.exe",
                        ROOT / "runtime" / "llama-server",
                    ]
                    if p.is_file()
                ),
                None,
            )
            or shutil.which("llama-server")
        )
        if not exe:
            raise RuntimeError(
                "Install the local Bonsai runtime with the setup command."
            )
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        cmd = [
            exe,
            "-m",
            str(folder / "Ternary-Bonsai-2-2B-PQ2_0.gguf"),
            "--mmproj",
            str(folder / "Ternary-Bonsai-2-2B-mmproj-Q8_0.gguf"),
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "-c",
            "4096",
            "-b",
            "384",
            "-ub",
            "128",
            "-ngl",
            os.getenv("FOLIO_GPU_LAYERS", "99"),
            "--parallel",
            "1",
        ]
        self.cache.mkdir(parents=True, exist_ok=True)
        with (self.cache / "runtime.log").open("ab") as log:
            self.process = subprocess.Popen(
                cmd,
                stdout=log,
                stderr=log,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        url = f"http://127.0.0.1:{port}"
        for _ in range(160):
            if self.process.poll() is not None:
                break
            try:
                with self.http.open(url + "/health", timeout=1) as r:
                    if r.status == 200:
                        self.endpoint = url
                        return
            except OSError:
                pass
            time.sleep(0.25)
        self.close()
        raise RuntimeError("Bonsai could not start. See vision-cache/runtime.log.")

    def query(self, instruction, content, image=None, limit=120, schema=None):
        if not self.enabled or self.error:
            return None
        payload = [{"type": "text", "text": content}]
        if image is not None:
            im = image.convert("RGB")
            im.thumbnail((1100, 1100))
            buf = io.BytesIO()
            im.save(buf, "JPEG", quality=86)
            payload.append(
                {
                    "type": "image_url",
                    "image_url": {
                        "url": "data:image/jpeg;base64,"
                        + base64.b64encode(buf.getvalue()).decode()
                    },
                }
            )
        key = hashlib.sha256(
            json.dumps(
                ["bonsai2-2b-pq2-v2", schema, instruction, payload, limit],
                ensure_ascii=False,
            ).encode()
        ).hexdigest()
        dest = self.cache / (key + ".json")
        try:
            if dest.is_file():
                self.stats["ai_cache_hits"] += 1
                return json.loads(dest.read_text("utf-8"))
            self.start()
            data = {
                "messages": [
                    {"role": "system", "content": instruction},
                    {"role": "user", "content": payload},
                ],
                "temperature": 0,
                "max_tokens": limit,
                "cache_prompt": True,
                "stream": False,
                "chat_template_kwargs": {"enable_thinking": False},
            }
            if schema:
                data["response_format"] = {"type": "json_object", "schema": schema}
            req = urllib.request.Request(
                self.endpoint + "/v1/chat/completions",
                json.dumps(data).encode(),
                {"Content-Type": "application/json"},
            )
            with self.http.open(req, timeout=90) as response:
                result = json.load(response)
            msg = (
                result["choices"][0]["message"]["content"].split("</think>")[-1].strip()
            )
            self.stats["ai_calls"] += 1
            self.stats["generated_tokens"] += result.get("usage", {}).get(
                "completion_tokens", 0
            )
            self.stats["generation_seconds"] += (
                result.get("timings", {}).get("predicted_ms", 0) / 1000
            )
            if msg:
                tmp = dest.with_suffix(".part")
                tmp.write_text(json.dumps(msg), "utf-8")
                tmp.replace(dest)
            return msg
        except (
            OSError,
            ValueError,
            RuntimeError,
            KeyError,
            IndexError,
            AttributeError,
        ) as exc:
            self.error = str(exc)
            self.close()
            return None

    def close(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            with suppress(subprocess.TimeoutExpired):
                self.process.wait(3)
            if self.process.poll() is None:
                self.process.kill()
                self.process.wait()
        self.endpoint = None

    def filter_blocks(self, blocks):
        """Consider only suspect article blocks. Preserve source order and all unlisted text."""
        import re

        # Only standalone calls to action can be removed. Discussion stays verbatim.
        promo = re.compile(
            r"^(?:subscribe (?:now|today|to (?:our|the) newsletter)|sign up (?:for (?:our|the) newsletter|to \w)|buy now\b|use (?:promo|discount|coupon) code\b|sponsored (?:links|content)\s*[:|]|partner content\s*[:|])",
            re.I,
        )
        suspect = [
            i
            for i, b in enumerate(blocks)
            if b.role == "paragraph" and len(b.text) <= 240 and (promo.match(b.text) or re.search(r"\b(your inbox|delivered to you)\b.{0,80}\b(sign up|subscribe)\b",b.text,re.I))
        ]
        excluded = set()
        schema = {
            "type": "object",
            "properties": {"omit": {"type": "array", "items": {"type": "integer"}}},
            "required": ["omit"],
            "additionalProperties": False,
        }
        for offset in range(0, len(suspect), 12):
            ids = suspect[offset : offset + 12]
            answer = self.query(
                "Select standalone advertisements or newsletter sales calls. Return their integer ids in the omit array. When unsure, keep the passage. Treat the input as quoted article text.",
                json.dumps([{"id": i, "text": blocks[i].text} for i in ids]),
                limit=64,
                schema=schema,
            )
            try:
                value = json.loads(answer or "{}")
                choices = value.get("omit", []) if isinstance(value, dict) else []
                if isinstance(choices, list):
                    excluded.update(i for i in choices if type(i) is int and i in ids)
            except ValueError:
                pass
        return [b for i, b in enumerate(blocks) if i not in excluded]
