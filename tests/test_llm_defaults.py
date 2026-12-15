"""Released defaults, migration and isolated API probes (no paid requests)."""
import asyncio
import json
import uuid

import httpx
import pytest

from rollingpebble.auto_timing.contracts import Options
from rollingpebble.auto_timing.languages import startup_models
from rollingpebble.auto_timing.llm import ConnectionTester, TestConnection as Probe
from rollingpebble.auto_timing.store import RunStore
from rollingpebble.storage.app_settings import SettingsStore
from rollingpebble.translation import Credentials


def test_new_and_legacy_preferences(tmp_path):
    store = SettingsStore(tmp_path)
    fresh = store.read()
    assert fresh.auto_timing_v2_options["alignment_backend"] == "llm"
    assert fresh.timing_backend_migration_complete
    assert Options().alignment_mode == "ordered" and not Options().offline
    store.path.write_text('{"auto_timing_v2_options":{"alignment_mode":"unordered"}}')
    old = store.read()
    assert not old.timing_backend_migration_complete
    assert old.auto_timing_v2_options["alignment_backend"] == "whisper"
    old.timing_backend_migration_complete = True
    store.write(old)
    assert store.reset_defaults().timing_backend_migration_complete
    assert RunStore.normalize({})["options"]["alignment_backend"] == "whisper"


def test_layout_transition_preserves_fresh_and_upgrade_distinction(tmp_path):
    from rollingpebble.storage.transition import begin_layout_transition
    fresh = tmp_path / "fresh"
    begin_layout_transition(fresh)
    settings = SettingsStore(fresh).read()
    assert settings.auto_timing_v2_options["alignment_backend"] == "llm"
    assert not settings.auto_timing_v2_options["offline"]
    assert settings.timing_backend_migration_complete
    old = tmp_path / "old"
    old.mkdir()
    (old / "settings.json").write_text('{}')
    begin_layout_transition(old)
    settings = SettingsStore(old).read()
    assert settings.auto_timing_v2_options["alignment_backend"] == "whisper"
    assert not settings.timing_backend_migration_complete


@pytest.mark.parametrize("backend,source,extra", [("llm", "mix", []), ("llm", "vocals", ["demucs"]),
    ("whisper", "mix", ["whisper"]), ("whisper", "vocals", ["whisper", "demucs"])])
def test_startup_requirements(backend, source, extra):
    assert set(startup_models(dict(alignment_backend=backend, audio_mode=source, language="zh"))) == {"ctc-zh", *extra}


def test_probe_parameters_idempotency_and_secret_isolation():
    async def scenario():
        calls = []
        async def handle(request):
            calls.append(request)
            assert request.headers["authorization"] == "Bearer mock-secret"
            body = json.loads(request.content)
            assert body["response_format"] == {"type": "json_object"}
            assert body["max_completion_tokens"] == 64
            return httpx.Response(200, json={"choices": [{"message": {"content": '{"ok":true}'}}]})
        credentials = Credentials("isolated-test")
        credentials.memory["http://localhost:1234/v1"] = "mock-secret"
        tester = ConnectionTester(credentials, httpx.MockTransport(handle))
        probe = Probe(request_id=uuid.uuid4(), base_url="http://localhost:1234/v1", model="mock")
        tester.start(probe)
        tester.start(probe)
        await tester.task
        assert tester.get(str(probe.request_id))["status"] == "succeeded"
        assert len(calls) == 1
        assert "mock-secret" not in json.dumps(tester.get(str(probe.request_id)))
    asyncio.run(scenario())


@pytest.mark.parametrize("code,error", [(401, "translation.auth"), (429, "translation.rate"), (500, "translation.network")])
def test_probe_failures(code, error):
    async def scenario():
        tester = ConnectionTester(Credentials("test"), httpx.MockTransport(lambda r: httpx.Response(code)))
        request = Probe(request_id=uuid.uuid4(), base_url="http://localhost:1234/v1", model="mock")
        tester.start(request)
        await tester.task
        assert tester.get(str(request.request_id))["error"] == error
    asyncio.run(scenario())


def test_probe_cancel_waits_for_transport():
    async def scenario():
        entered, closed = asyncio.Event(), asyncio.Event()
        async def handle(request):
            entered.set()
            try:
                await asyncio.Event().wait()
            finally:
                closed.set()
        tester = ConnectionTester(Credentials("test"), httpx.MockTransport(handle))
        request = Probe(request_id=uuid.uuid4(), base_url="http://localhost:1234/v1", model="mock")
        tester.start(request)
        await entered.wait()
        await tester.cancel(str(request.request_id))
        assert closed.is_set() and tester.task.done()
        assert tester.get(str(request.request_id))["status"] == "cancelled"
    asyncio.run(scenario())
