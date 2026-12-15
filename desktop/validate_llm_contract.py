"""Exercise an installed local engine with synthetic CTC and a loopback API.

No weights, audio inference, external network or real credentials are used.
The real engine request parser, LLM transport, native timing, artifacts and host
protocol validator participate. This is not a model-quality benchmark.
"""
from __future__ import annotations

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading

from rollingpebble.auto_timing import llm
from rollingpebble.auto_timing.protocol import EventStream

SYNTHETIC_CTC = '''import numpy as np
from pyroller import runtime
from pyroller.backends.codec import Vocabulary
class CTC:
    inference_seconds = load_seconds = 0.
    cache_hits = 0
    origin = 0.
    step = .02
    vocabulary = Vocabulary({"<pad>": 0, "A": 1, "B": 2, "C": 3, "D": 4}, 0)
    cache = None
    def __init__(self, *args): pass
    def __iter__(self):
        logp = np.log(np.array([[.996, .001, .001, .001, .001]] * 100, dtype=np.float32))
        logp[20:24] = np.log([.001, .996, .001, .001, .001])
        yield dict(start_frame=0, end_frame=100, logp=logp, cached=False, audio_available_until=2.)
    def close(self): pass
def model(kind, config):
    if kind != "ctc": raise AssertionError("Whisper must not load")
    return config.cache_dir
runtime.decode_audio = lambda path: np.zeros(32000, dtype=np.float32)
runtime.resolve_model = model
runtime.CTCStream = CTC
'''


def validate(python):
    seen = []
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            assert self.path == "/v1/chat/completions" and self.headers.get("Authorization") is None
            assert body["response_format"] == {"type": "json_object"}
            assert body["model"] == "mock-only"
            assert body["max_completion_tokens"] == 12000
            context = json.loads(body["messages"][1]["content"])
            seen.append(context["mode"])
            # No optional word anchors: refinement must work from coarse proposals.
            prediction = {"instances": [
                dict(line=0, status="matched", source="acoustic", start=.36, first=0, last=0),
                dict(line=1, status="ambiguous", source="mixed", start=1.1, first=0, last=0),
                dict(line=2, status="ambiguous", source="context", start=1.5, first=None, last=None),
                dict(line=3, status="unlocated", start=None, first=None, last=None),
            ]}
            answer = {"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(prediction)}}]}
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps(answer).encode())
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with tempfile.TemporaryDirectory(prefix="rollingpebble-llm-contract-") as temporary:
            root = Path(temporary)
            (root / "sitecustomize.py").write_text(SYNTHETIC_CTC)
            audio, lyrics = root / "audio.wav", root / "lyrics.txt"
            audio.write_bytes(b"synthetic input, never decoded")
            lyrics.write_text("a\nb\nc\nd\n")
            for mode in ("ordered", "unordered"):
                for offline in (False, True):
                    folder = root / (mode + ("-cached" if offline else "-online"))
                    folder.mkdir()
                    identifier = folder.name
                    output = folder / "output"
                    payload = dict(protocol_version=2, request_id=identifier, audio=str(audio), lyrics=str(lyrics),
                        output=str(output), options=dict(alignment_backend="llm", alignment_mode=mode,
                        language="en", offline=offline, llm_base_url=f"http://127.0.0.1:{server.server_port}/v1",
                        llm_model="mock-only", llm_api_key_env=llm.KEY_ENV, cache_dir=str(root / "cache")))
                    path = folder / "request.json"
                    path.write_text(json.dumps(payload))
                    env = {**os.environ, "PYTHONPATH": str(root), llm.KEY_ENV: llm.NO_KEY,
                           "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
                           "HTTP_PROXY": "http://127.0.0.1:1", "NO_PROXY": ""}
                    command = llm.launch_command([str(python.absolute())], folder)
                    result = subprocess.run([*command, "run", "--request", str(path)], env=env,
                                            capture_output=True, text=True, timeout=30)
                    stream = EventStream(identifier, mode, ["a", "b", "c", "d"], "en", "llm")
                    for raw in result.stdout.splitlines():
                        stream.accept(raw)
                    alignment = stream.finish(result.returncode, output)
                    rows = alignment["lines"]
                    assert [row["text"] for row in rows] == ["a", "b"]
                    assert abs(rows[0]["start"] - .4) < .03
                    assert rows[0]["timing_method"] == "anchored_ctc"
                    assert rows[0]["correspondence_source"] == "acoustic"
                    assert rows[1]["start"] == 1.1 and rows[1]["timing_method"] == "llm_coarse"
                    assert rows[1]["correspondence_source"] == "mixed"
                    # Finalized means computation ended, never human verification.
                    assert all(row["status"] == "needs_review" and row["finalized"] for row in rows)
                    assert rows[0]["timing_status"] == "ctc_supported_unverified"
                    assert rows[1]["timing_status"] == "coarse_unverified"
                    diagnostics = json.loads((output / "result.json").read_text())
                    assert diagnostics["prompt_version"] == "line-recall-v2"
                    assert [row["text"] for row in diagnostics["inferred_occurrences"]] == ["c"]
                    reasons = {row["text"]: row["reason"] for row in diagnostics["unaligned_lines"]}
                    assert reasons == {"c": "llm_context_only", "d": "llm_unlocated"}
                    if mode == "ordered":
                        assert [row["input_line_index"] for row in alignment["unaligned_lines"]] == [2, 3]
                    assert stream.terminal["metrics"]["llm_coarse_instances"] == 1
                    assert stream.terminal["metrics"]["llm_refined_instances"] == 1
                    assert stream.terminal["metrics"]["llm_cache_hits"] == int(offline)
                    assert "whisper" not in [json.loads(line).get("stage") for line in result.stdout.splitlines()]
            assert seen == ["ordered", "unordered"]
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
    print("Installed LLM engine: ordered/unordered, refinement, coarse fallback, context exclusion and offline replay passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python", type=Path, required=True)
    validate(parser.parse_args().python)
