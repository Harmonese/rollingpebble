"""Host boundary for the released LLM engine. No alignment algorithms here."""
from __future__ import annotations

import subprocess
import asyncio
import json
import uuid

import httpx

from pydantic import BaseModel, ConfigDict, Field

from rollingpebble.messages import AppError
from rollingpebble.translation import validate_url

KEY_ENV = "ROLLINGPEBBLE_TIMING_LLM_KEY"
NO_KEY = "rollingpebble-local-no-key"


class KeyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    base_url: str = Field(max_length=2048)
    api_key: str = Field(max_length=8192)


class TestConnection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: uuid.UUID
    base_url: str = Field(max_length=2048)
    model: str = Field(min_length=1, max_length=256)


class ConnectionTester:
    """One session-only cancellable probe, independent of inference resources."""
    def __init__(self, credentials, transport=None):
        self.credentials = credentials
        self.transport = transport
        self.jobs = {}
        self.task = None

    def start(self, request):
        ident = str(request.request_id)
        target = address(request.base_url)
        if not request.model.strip():
            raise AppError("timing.llm_config", "Configure the Auto Timing LLM connection in Settings.")
        fingerprint = (target, request.model, self.credentials.get(target))
        if ident in self.jobs:
            if self.jobs[ident][0] != fingerprint:
                raise ValueError("Connection test request changed")
            return self.get(ident)
        if self.task and not self.task.done():
            raise RuntimeError("A connection test is already running")
        self.jobs[ident] = (fingerprint, {"id": ident, "status": "running", "error": None})
        self.task = asyncio.create_task(self._run(ident, fingerprint))
        return self.get(ident)

    def get(self, ident):
        if ident not in self.jobs:
            raise FileNotFoundError(ident)
        return dict(self.jobs[ident][1])

    async def cancel(self, ident):
        job = self.get(ident)
        if job["status"] == "running" and self.task:
            self.task.cancel()
            try:
                await self.task
            except asyncio.CancelledError:
                self.jobs[ident][1]["status"] = "cancelled"
        return self.get(ident)

    async def _run(self, ident, fingerprint):
        target, model, secret = fingerprint
        job = self.jobs[ident][1]
        try:
            if any(c in secret for c in "\r\n"):
                raise ValueError("Invalid key")
            headers = {"Authorization": f"Bearer {secret}"} if secret else {}
            async with httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=20,
                                         transport=self.transport) as client:
                response = await client.post(target + "/chat/completions", headers=headers, json={
                    "model": model, "response_format": {"type": "json_object"}, "max_completion_tokens": 64,
                    "messages": [{"role": "user", "content": 'Return only JSON: {"ok":true}'}]})
                response.raise_for_status()
                content = response.json()["choices"][0]["message"]["content"]
                if json.loads(content) != {"ok": True}:
                    raise ValueError("Invalid test response")
            job["status"] = "succeeded"
        except asyncio.CancelledError:
            job["status"] = "cancelled"
        except httpx.HTTPStatusError as exc:
            job.update(status="failed", error="translation.auth" if exc.response.status_code in (401, 403)
                       else "translation.rate" if exc.response.status_code == 429 else "translation.network")
        except httpx.TimeoutException:
            job.update(status="failed", error="translation.timeout")
        except (ValueError, KeyError, IndexError, TypeError):
            job.update(status="failed", error="translation.format")
        except Exception:
            job.update(status="failed", error="translation.network")


def address(value):
    return validate_url(value.strip()).removesuffix("/chat/completions")


def configure(options, credentials, env):
    """Freeze public config and put the address-bound credential only in the child env."""
    if not options.get("llm_base_url") or not options.get("llm_model", "").strip():
        raise AppError("timing.llm_config", "Configure the Auto Timing LLM connection in Settings.")
    options["llm_base_url"] = address(options["llm_base_url"])
    options["llm_model"] = options["llm_model"].strip()
    options["llm_api_key_env"] = KEY_ENV
    secret = credentials.get(options["llm_base_url"])
    # Anonymous compatible services need no key. Never reuse another address's key.
    if any(c in secret for c in "\r\n"):
        raise AppError("timing.llm_key", "Invalid Auto Timing API key.")
    env[KEY_ENV] = secret or NO_KEY
    # Model-download proxy settings must never route LLM requests or credentials.
    for name in tuple(env):
        if name.lower().endswith("_proxy"):
            env.pop(name)


def require_capability(python, env):
    script = ("import json; from dataclasses import fields; from pyroller.config import EngineConfig; "
              "print(json.dumps('alignment_backend' in {f.name for f in fields(EngineConfig)}))")
    result = subprocess.run([python, "-c", script], env=env, text=True, capture_output=True, timeout=30)
    if result.returncode or result.stdout.strip() != "true":
        raise AppError("timing.llm_unsupported", "Prepare the bundled py-roller 0.11 environment in Settings.")


# Executed by the managed interpreter. Keep this stdlib-only so the engine does
# not depend on the host package. Network policy changes transport, not alignment.
LAUNCHER = '''import json, os, runpy, sys, urllib.request
options = json.load(open(sys.argv[-1], encoding="utf-8"))["options"]
endpoint = options["llm_base_url"].rstrip("/") + "/chat/completions"
class Guard(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None
    def http_request(self, req):
        if req.full_url != endpoint or req.get_method() != "POST" or options["offline"]:
            raise ValueError("Network request blocked by Auto Timing policy")
        if req.get_header("Authorization") == "Bearer rollingpebble-local-no-key":
            req.remove_header("Authorization")
        return req
    https_request = http_request
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), Guard())
urllib.request.install_opener(opener)
# 0.11 uses a private opener instead of urlopen; apply the same host policy to
# that transport seam, without changing matching, prompts or timing behavior.
from pyroller.backends import llm as transport
transport.open_request = lambda request, *, timeout: opener.open(request, timeout=timeout)
sys.argv = ["pyroller", *sys.argv[1:]]
runpy.run_module("pyroller", run_name="__main__")
'''


def launch_command(command, folder):
    path = folder / "llm_launcher.py"
    path.write_text(LAUNCHER, encoding="utf-8")
    return [command[0], str(path)]
