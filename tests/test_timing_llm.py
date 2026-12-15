"""Development backend boundaries; no weights, inference or paid requests."""
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from rollingpebble.auto_timing import llm
from rollingpebble.auto_timing.contracts import Options, RunRequest
from rollingpebble.auto_timing.languages import engine_options, required_models
from rollingpebble.auto_timing.protocol import EventStream, ProtocolError
from rollingpebble.auto_timing.service import AutoTimingService
from rollingpebble.messages import AppError
from rollingpebble.translation import Credentials
from test_auto_timing_v2 import event, finish_fixture, service_fixture


@pytest.mark.parametrize("language,kind", [("en", "ctc"), ("zh", "ctc-zh"), ("zh-en", "ctc-zh"), ("mul", "ctc-mul")])
def test_backend_and_language_are_independent(language, kind):
    options = Options(alignment_backend="llm", whisper_model="/unused", llm_model="local-model").model_dump()
    selected = engine_options(options, language)
    assert required_models(selected) == [kind]
    assert "whisper_model" not in selected
    selected["audio_mode"] = "vocals"
    assert required_models(selected) == [kind, "demucs"]
    published = engine_options(Options(alignment_backend="whisper").model_dump(), language)
    assert published["alignment_backend"] == "whisper"
    assert required_models(published)[0] == "whisper"


def test_credentials_are_address_bound_and_never_in_options():
    credentials = Credentials("test-only")
    credentials.memory["https://provider.test/v1"] = "private-key"
    options = Options(alignment_backend="llm", offline=False,
                      llm_base_url="https://provider.test/v1/chat/completions", llm_model="model").model_dump()
    env = {"HTTP_PROXY": "http://download-proxy", "https_proxy": "http://shell-proxy"}
    llm.configure(options, credentials, env)
    assert env == {llm.KEY_ENV: "private-key"}
    assert "private-key" not in json.dumps(options)
    assert options["llm_api_key_env"] == llm.KEY_ENV
    options["llm_base_url"] = "https://other.test/v1"
    changed_env = {}
    llm.configure(options, credentials, changed_env)
    assert changed_env[llm.KEY_ENV] == llm.NO_KEY
    for name, value in [("llm_api_key", "secret"), ("llm_api_key_file", "/secret"), ("llm_api_key_env", "SHELL_KEY")]:
        with pytest.raises(ValueError):
            Options.model_validate({name: value})


def test_local_anonymous_and_offline_configuration():
    options = Options(alignment_backend="llm", offline=False,
                      llm_base_url="http://127.0.0.1:1234/v1", llm_model="local").model_dump()
    env = {}
    llm.configure(options, Credentials(), env)
    assert env[llm.KEY_ENV] == llm.NO_KEY
    options.update(offline=True, llm_base_url="https://provider.test/v1")
    llm.configure(options, Credentials(), {})
    options["llm_base_url"] = "http://public.example/v1"
    with pytest.raises(AppError):
        llm.configure(options, Credentials(), {})


def test_capability_not_version_number_controls_development_backend(monkeypatch):
    monkeypatch.setattr(llm.subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, 0, "false"))
    with pytest.raises(AppError, match="0.11 environment"):
        llm.require_capability("python", {})


def test_run_freezes_connection_but_no_secret_on_disk(tmp_path, monkeypatch):
    service, _ = service_fixture(tmp_path)
    monkeypatch.setattr(llm, "require_capability", lambda *a: None)
    service.credentials.memory["https://provider.test/v1"] = "secret-test-value"
    options = Options(alignment_backend="llm", offline=False, llm_base_url="https://provider.test/v1", llm_model="model")
    record, env = service._record(RunRequest(project_id="p1", options=options))
    folder = service.store.folder(record["id"])
    payload = json.loads((folder / "request.json").read_text())
    assert payload["options"]["alignment_backend"] == "llm"
    assert payload["options"]["offline"] is False
    assert env[llm.KEY_ENV] == "secret-test-value"
    assert record["options"]["llm_model"] == "model"
    assert record["command"][1].endswith("llm_launcher.py")
    assert not Path(payload["output"]).exists()
    assert all("secret-test-value" not in p.read_text() for p in folder.iterdir() if p.suffix in {".json", ".py", ".txt"})


def test_preflight_checks_only_ctc_and_passes_explicit_backend(tmp_path, monkeypatch):
    from types import SimpleNamespace
    service, _ = service_fixture(tmp_path)
    monkeypatch.setattr(llm, "require_capability", lambda *a: None)
    monkeypatch.setattr("rollingpebble.auto_timing.service.resolve_language", lambda *a: "zh")
    checked = []
    service.runtime.models.require = lambda options: checked.extend(required_models(options))
    def doctor(command, **kwargs):
        assert "doctor" in command
        assert command[command.index("--alignment-backend") + 1] == "llm"
        assert "--whisper-model" not in command
        assert kwargs["env"]["HF_HUB_OFFLINE"] == "1"
        return SimpleNamespace(returncode=0, stdout=json.dumps({"runtime_ok": True, "ready": True,
            "engine_version": "0.11.0", "capabilities": {"protocol_versions": [2]}}))
    monkeypatch.setattr("rollingpebble.auto_timing.service.subprocess.run", doctor)
    request = RunRequest(project_id="p1", options=Options(alignment_backend="llm", offline=False,
        llm_base_url="http://localhost:1234/v1", llm_model="local", whisper_model="/invalid-unused"))
    result = AutoTimingService.preflight(service, request)
    assert checked == ["ctc-zh"]
    assert result["ready"] and result["requested_language"] == "auto" and result["language"] == "zh"


def test_key_api_is_scoped_guarded_and_does_not_store_plaintext(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from rollingpebble.config import Settings
    from rollingpebble.main import create_app
    monkeypatch.setattr(Credentials, "set", lambda self, target, key: self.memory.update({target: key}))
    with TestClient(create_app(Settings(data_dir=tmp_path)), base_url="http://127.0.0.1") as client:
        body = {"base_url": "https://provider.test/v1", "api_key": "test-secret-not-real"}
        route = "/api/auto-timing/llm/key"
        assert client.put(route, json=body).status_code == 403
        headers = {"X-RollingPebble-Client": "auto-timing", "Origin": "https://other.test"}
        assert client.put(route, json=body, headers=headers).status_code == 403
        headers["Origin"] = "http://127.0.0.1"
        response = client.put(route, json=body, headers=headers)
        assert response.status_code == 200 and response.json()["has_key"]
        assert "test-secret-not-real" not in response.text
        assert not client.get(route, params={"base_url": "https://different.test/v1"}).json()["has_key"]
        assert not client.get("/api/translation/connection").json()["has_key"]
        assert "test-secret-not-real" not in (tmp_path / "settings.json").read_text()
        assert client.get("/api/projects").json() == []


def test_backend_preference_patch_preserves_connection(tmp_path):
    from fastapi.testclient import TestClient
    from rollingpebble.config import Settings
    from rollingpebble.main import create_app
    with TestClient(create_app(Settings(data_dir=tmp_path)), base_url="http://127.0.0.1") as client:
        connection = {"llm_base_url": "http://localhost:1234/v1", "llm_model": "local-model", "llm_timeout": 240}
        assert client.post("/api/settings", json={"auto_timing_v2_options": connection}).status_code == 200
        assert client.post("/api/settings", json={"auto_timing_v2_options": {
            "alignment_backend": "llm", "offline": False}}).status_code == 200
        saved = client.get("/api/settings").json()["auto_timing_v2_options"]
        assert all(saved[key] == value for key, value in connection.items())
        assert saved["alignment_backend"] == "llm" and saved["offline"] is False
        assert client.get("/api/projects").json() == []


def test_backend_identity_bound_to_snapshot_and_artifact(tmp_path):
    stream = EventStream("test", alignment_backend="llm")
    stream.accept(event(1, "started"))
    fields = dict(revision=1, final=True, audio_available_until=2, lines=[])
    with pytest.raises(ProtocolError, match="backend"):
        stream.accept(event(2, "snapshot", **fields))
    complete, paths = finish_fixture(tmp_path)
    complete.alignment_backend = "llm"
    complete.snapshot["alignment_backend"] = "llm"
    with pytest.raises(ProtocolError, match="backend"):
        complete.finish(0, tmp_path)
    path = Path(paths["alignment"])
    data = json.loads(path.read_text())
    data["alignment_backend"] = "llm"
    path.write_text(json.dumps(data))
    assert complete.finish(0, tmp_path)["alignment_backend"] == "llm"


@pytest.mark.parametrize("redirect,key,offline,expected", [(False, "secret", False, 0), (False, llm.NO_KEY, False, 0), (True, "secret", False, 1), (False, "secret", True, 1)])
def test_launcher_direct_transport_and_redirect_policy(tmp_path, redirect, key, offline, expected):
    seen = []
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            seen.append((self.path, self.headers.get("Authorization")))
            self.rfile.read(int(self.headers.get("Content-Length", 0)))
            self.send_response(302 if redirect else 200)
            if redirect:
                self.send_header("Location", "/stolen")
            self.end_headers()
            self.wfile.write(b'{}')

        def do_GET(self):
            seen.append((self.path, self.headers.get("Authorization")))
            self.send_response(200)
            self.end_headers()
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        package = tmp_path / "pyroller"
        package.mkdir()
        (package / "__init__.py").write_text("")
        (package / "backends").mkdir()
        (package / "backends" / "__init__.py").write_text("")
        (package / "backends" / "llm.py").write_text("def open_request(*args, **kwargs): raise AssertionError('Host policy was bypassed')")
        (package / "__main__.py").write_text('''import json, os, sys, urllib.request
config = json.load(open(sys.argv[-1]))["options"]
request = urllib.request.Request(config["llm_base_url"] + "/chat/completions", data=b"{}",
    headers={"Authorization": "Bearer " + os.environ["ROLLINGPEBBLE_TIMING_LLM_KEY"]})
from pyroller.backends.llm import open_request
open_request(request, timeout=2).read()
''')
        (tmp_path / "request.json").write_text(json.dumps({"options": {
            "llm_base_url": f"http://127.0.0.1:{server.server_port}/v1", "offline": offline}}))
        command = llm.launch_command([sys.executable], tmp_path)
        result = subprocess.run([*command, "run", "--request", str(tmp_path / "request.json")],
                                env={**os.environ, "PYTHONPATH": str(tmp_path), llm.KEY_ENV: key,
                                     "HTTP_PROXY": "http://127.0.0.1:1", "NO_PROXY": ""},
                                text=True, capture_output=True, timeout=10)
        assert bool(result.returncode) == bool(expected)
        assert len(seen) == (0 if offline else 1)
        if seen:
            assert seen == [("/v1/chat/completions", None if key == llm.NO_KEY else "Bearer " + key)]
    finally:
        server.shutdown()
        server.server_close()
        worker.join()
