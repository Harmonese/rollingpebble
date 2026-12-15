import sys

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from rollingpebble.api.context import service_call
from rollingpebble.auto_timing.contracts import AppliedRequest, BatchRequest, DraftUpdate, ModelAction, RunRequest
from rollingpebble.auto_timing.service import audio_identity
from rollingpebble.auto_timing.llm import KeyUpdate, TestConnection, ConnectionTester, address
from rollingpebble.auto_timing.store import ACTIVE, now
from rollingpebble.storage.files import resolve_audio_path


def create_auto_timing_router(services):
    def origin(request: Request):
        if "/llm/" in request.url.path and request.url.hostname not in {"127.0.0.1", "localhost", "::1", services.settings.host}:
            raise HTTPException(403, detail={"code": "translation.origin"})
        supplied = request.headers.get("origin")
        allowed = {str(request.base_url).rstrip("/")}
        if not getattr(sys, "frozen", False):
            allowed.update({"http://127.0.0.1:5173", "http://localhost:5173"})
        if request.headers.get("sec-fetch-site") == "cross-site" or (supplied and supplied not in allowed):
            raise HTTPException(403, detail={"code": "translation.origin"})
        if "/llm/" in request.url.path and request.method != "GET" and request.headers.get("x-rollingpebble-client") != "auto-timing":
            raise HTTPException(403, detail={"code": "translation.origin"})

    router = APIRouter(prefix="/api/auto-timing", dependencies=[Depends(origin)])
    service = services.auto_timing
    tester = ConnectionTester(service.credentials)
    service.connection_tester = tester

    @router.post("/llm/test")
    async def test_connection(body: TestConnection):
        return service_call(lambda: tester.start(body))

    @router.get("/llm/test/{ident}")
    async def test_status(ident: str):
        return service_call(lambda: tester.get(ident))

    @router.post("/llm/test/{ident}/cancel")
    async def cancel_test(ident: str):
        return await tester.cancel(ident)

    def key_report(base_url):
        target = address(base_url)
        return {"has_key": bool(service.credentials.get(target)),
                "key_persistent": service.credentials.persistence.get(target, True)}

    @router.get("/llm/key")
    def get_key(base_url: str):
        return service_call(lambda: key_report(base_url))

    @router.put("/llm/key")
    def put_key(body: KeyUpdate):
        def save():
            target = address(body.base_url)
            if any(c in body.api_key for c in "\r\n"):
                raise ValueError("Invalid API key")
            service.credentials.set(target, body.api_key)
            return key_report(target)
        return service_call(save)

    @router.post("/preflight")
    def preflight(request: RunRequest):
        return service_call(lambda: service.preflight(request))

    @router.post("/requirements")
    def requirements(request: BatchRequest):
        def inspect():
            required = []
            for project_id in request.project_ids:
                plan = service.preflight(RunRequest(project_id=project_id, options=request.options), check_models=False)
                required.extend(plan["required_models"])
            return {"kinds": list(dict.fromkeys(required))}
        return service_call(inspect)

    @router.post("/runs")
    def start(request: RunRequest):
        return service_call(lambda: service.start(request))

    @router.post("/runs/{run_id}/retry")
    def retry_run(run_id: str, request: RunRequest):
        return service_call(lambda: service.start(request, retry_of=run_id))

    @router.get("/runs")
    def history(project_id: str | None = None):
        return [{k: v for k, v in r.items() if k not in {"snapshot", "progress"}} for r in service.store.list(project_id)]

    @router.get("/runs/{run_id}")
    def get(run_id: str):
        return service_call(lambda: service.store.get(run_id))

    @router.post("/runs/{run_id}/cancel")
    def cancel(run_id: str):
        return service_call(lambda: service.cancel(run_id))

    @router.get("/runs/{run_id}/draft")
    def draft(run_id: str):
        return service_call(lambda: service.store.draft(run_id))

    @router.put("/runs/{run_id}/draft")
    def save_draft(run_id: str, request: DraftUpdate):
        try:
            return service.store.save_draft(run_id, request)
        except FileExistsError as exc:
            raise HTTPException(409, str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(404, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @router.get("/runs/{run_id}/binding")
    def binding(run_id: str):
        def check():
            run = service.store.get(run_id)
            project = services.projects.get(run["project_id"])
            path = resolve_audio_path(services.projects.projects_root, project)
            return {"matches": bool(path and audio_identity(path) == run["audio_identity"])}
        return service_call(check)

    @router.post("/runs/{run_id}/applied")
    def applied(run_id: str, request: AppliedRequest):
        def record():
            with service.store.lock:
                run = service.store.get(run_id)
                if run["status"] in ACTIVE:
                    raise ValueError("Run is still active")
                if service.store.draft(run_id)["version"] != request.version:
                    raise ValueError("Draft changed")
                return service.store.update(run_id, applied=[*run["applied"], {"at": now(), "version": request.version}])
        return service_call(record)

    @router.get("/runs/{run_id}/diagnostics")
    def diagnostics(run_id: str):
        def read():
            folder = service.store.folder(run_id)
            path = folder / "stderr.log"
            # UI receives only the tail; complete logs remain on disk.
            with path.open("rb") as file:
                file.seek(max(0, path.stat().st_size - 65536))
                text = file.read().decode("utf-8", errors="replace")
            return {"path": str(folder), "stderr": text}
        return service_call(read)

    @router.get("/runs/{run_id}/lrc")
    def export(run_id: str):
        def read():
            run = service.store.get(run_id)
            if run["status"] != "completed":
                raise ValueError("No complete engine result")
            return FileResponse(service.store.folder(run_id) / "output" / "result.lrc", filename="result.lrc")
        return service_call(read)

    @router.post("/batches")
    def batch(request: BatchRequest):
        return service_call(lambda: service.batch(request))

    @router.get("/batches/{batch_id}")
    def get_batch(batch_id: str):
        def read():
            parent = service.store.get(batch_id)
            return {**parent, "runs": [{k: v for k, v in service.store.get(r).items() if k not in {"snapshot", "command"}}
                                      for r in parent["children"]]}
        return service_call(read)

    @router.post("/batches/{batch_id}/cancel")
    def cancel_batch(batch_id: str):
        return service_call(lambda: service.cancel(batch_id))

    @router.post("/batches/{batch_id}/retry")
    def retry(batch_id: str):
        def retry_failed():
            parent = service.store.get(batch_id)
            if parent["status"] in ACTIVE:
                raise ValueError("Queue is still active")
            ids = [r["project_id"] for rid in parent["children"]
                   if (r := service.store.get(rid))["status"] == "failed"]
            return service.batch(BatchRequest(project_ids=ids, options=parent["options"]),
                                 languages={r["project_id"]: r["language"] for rid in parent["children"]
                                            if (r := service.store.get(rid))["project_id"] in ids})
        return service_call(retry_failed)

    @router.post("/batches/{batch_id}/resume")
    def resume(batch_id: str):
        def resume_pending():
            parent = service.store.get(batch_id)
            if parent["status"] in ACTIVE:
                raise ValueError("Queue is still active")
            ids = [r["project_id"] for rid in parent["children"]
                   if (r := service.store.get(rid))["status"] in {"interrupted", "cancelled"}]
            return service.batch(BatchRequest(project_ids=ids, options=parent["options"]),
                                 languages={r["project_id"]: r["language"] for rid in parent["children"]
                                            if (r := service.store.get(rid))["project_id"] in ids})
        return service_call(resume_pending)

    @router.get("/models")
    def models():
        return service_call(services.runtime.models.snapshot)

    @router.post("/models")
    def manage_models(request: ModelAction):
        return service_call(lambda: services.runtime.models.start(request))


    @router.delete("/runs/{run_id}")
    def delete_result(run_id: str):
        return service_call(lambda: service.delete_results(run_id, kind="run"))

    @router.delete("/batches/{batch_id}")
    def delete_batch(batch_id: str):
        return service_call(lambda: service.delete_results(batch_id, kind="batch"))

    return router
