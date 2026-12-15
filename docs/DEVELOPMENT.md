# Development

Run commands from the repository root unless a command explicitly changes directory. Source development needs Python 3.10+, Node.js and pnpm (the repository pins pnpm 10.11.0). Auto Timing needs a separate Python 3.12 runtime.

```sh
python -m venv .venv
. .venv/bin/activate
python -m pip install -e '.[dev]'
pnpm install
rollingpebble dev
```

On Windows activate `.venv\Scripts\Activate.ps1` in PowerShell. The frontend development server is `127.0.0.1:5173`; it proxies `/api` to the default backend at `127.0.0.1:6789`. If changing the backend port, adjust the Vite proxy too.

Alternatively run `rollingpebble serve --reload` and `pnpm dev` in separate terminals. `pnpm build` produces `frontend/dist`; `rollingpebble serve` serves built assets. See [Desktop packaging](DESKTOP.md) for the native shell.

## Boundaries

- `frontend/src/app`: workspace composition and orchestration.
- `frontend/src/domain`: lyrics, timing options, and audio-domain behavior.
- `frontend/src/features`: project, import, timing, publishing and settings panels.
- `frontend/src/ui`: reusable controls, modal and confirmation behavior.
- `frontend/src/shared`: API contracts, events and shared helpers.
- `backend/rollingpebble/api`: HTTP contracts; business behavior belongs in services.
- `backend/rollingpebble/runtime`: isolated environment, installation and reports.
- `desktop` and `src-tauri`: native packaging and backend lifecycle.

Reuse existing panels, buttons, action rows, theme variables and localized messages. Keep transient audio separate from saved ProjectModel identity. New features must not silently persist a temporary workspace.

## Checks

```sh
pnpm -C frontend check:type
pnpm -C frontend check:lint
pnpm -C frontend check:i18n:zh
python -m ruff check backend tests desktop
python -m pytest -q
node frontend/scripts/test-lyric-marks.mjs
node frontend/scripts/test-lrc-timestamp-transform.mjs
node frontend/scripts/test-text-download.mjs
node frontend/scripts/test-translation.mjs
node frontend/scripts/test-editor-commit.mjs
node frontend/scripts/test-paired-editor.mjs
node frontend/scripts/test-translation-task.mjs
node frontend/scripts/test-workspace-audio.mjs
node frontend/scripts/test-external-player.mjs
node frontend/scripts/test-external-controls.mjs
node frontend/scripts/test-playback-source.mjs
node frontend/scripts/test-player-clock.mjs
node frontend/scripts/test-deferred-slider.mjs
node frontend/scripts/test-editor-metadata-refresh.mjs
node frontend/scripts/test-desktop-exit.mjs
node frontend/scripts/test-workspace-metadata.mjs
node frontend/scripts/test-workspace-recovery-integration.mjs
node frontend/scripts/test-project-navigation.mjs
node frontend/scripts/test-project-panels.mjs
node frontend/scripts/test-workspace-panel-keys.mjs
node frontend/scripts/test-timing-preview.mjs
node frontend/scripts/test-preview-presentation.mjs
node frontend/scripts/test-review-readonly.mjs
node frontend/scripts/test-runtime-preparation.mjs
node frontend/scripts/test-batch-panel.mjs
node frontend/scripts/test-playback-rate.mjs
node frontend/scripts/test-startup.mjs
node frontend/scripts/test-confirm-dialog.mjs
node frontend/scripts/test-ui-consistency.mjs
node frontend/scripts/test-model-setup.mjs
node frontend/scripts/test-engine-models.mjs
node frontend/scripts/test-timing-languages.mjs
node frontend/scripts/test-storage-transition.mjs
pnpm -C frontend build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml
clang -fobjc-arc -fblocks -framework Foundation -Wall -Wextra -Werror desktop/mediaremote/test_fractional_rate.m -o /tmp/rollingpebble-rate-test
/tmp/rollingpebble-rate-test
```

The Chinese i18n gate is required. Other locales still contain historical English fallback text. Run dprint on changed frontend files; avoid unrelated whole-repository formatting churn.

Auto Timing uses the separate Protocol v2 engine described in [Architecture](ARCHITECTURE.md#protocol-v2). Source installations need the prepared platform wheelhouse in `desktop/engine`; the desktop bundles it. For automatic preparation from source, set
`ROLLINGPEBBLE_APP_RESOURCES` to the absolute `desktop` directory after preparing
both its engine resources and standalone Python. There is no system-Python fallback.
For native multilingual component checks without model downloads or inference, run `python desktop/validate_pronunciation.py --python <managed-venv-python> --components <app-resources>/engine/espeak`; it checks long, relocated Unicode paths with no Homebrew PATH.
Real inference acceptance uses `desktop/validate_engine.py --data-dir <isolated-root> --audio <sample.wav> --lyrics <plain.txt>` after explicit model preparation. It never writes to the source sample or user projects. No automated browser/page tests are required for this upgrade; the maintainer handles interactive acceptance.

## Local development engine

Production packaging pins released py-roller 0.11.0. The following optional workflow is only for testing further sibling py-roller changes. Do not replace production resources with development snapshots.
Build an immutable source snapshot with a Python 3.12 build interpreter containing
setuptools, wheel and pybind11. This consumes the existing wheelhouse offline,
rejects changed runtime dependencies and leaves the sibling checkout untouched:

```sh
build/desktop-venv/bin/python desktop/prepare_local_engine.py \
  --source ../py-roller --python ../py-roller/.venv/bin/python \
  --destination output/llm-local/resources
pnpm -C frontend build
ROLLINGPEBBLE_APP_RESOURCES="$PWD/output/llm-local/resources" \
LRC_ROLLER_DATA_DIR="$PWD/output/llm-local/data" \
LRC_ROLLER_FRONTEND_DIST="$PWD/frontend/dist" \
PYTHONPATH="$PWD/backend" \
build/desktop-venv/bin/rollingpebble serve --port 6791
```

Use a new destination for each snapshot. A SHA-256 source manifest distinguishes
uncommitted builds sharing a release version. Startup preparation consumes this
resource set; it does not download models. In Settings → Auto Timing, select the
experimental LLM backend, then set the API base URL and model. Settings saves
connection fields automatically; save the optional key separately. Use a service supporting JSON-object output and
`max_completion_tokens`. Models remain explicit downloads; mock/API-contract
checks do not establish alignment quality. Connections are independent of
Translation and model-download proxies. Cache-only mode needs a previously
validated identical response. Never use a real paid service in automated tests.

Run `python -m pytest -q tests/test_timing_llm.py` and
`node frontend/scripts/test-timing-llm.mjs` for host-boundary tests without weights.
After preparing the isolated runtime, run the installed-engine contract check:

```sh
PYTHONPATH="$PWD/backend" build/desktop-venv/bin/python desktop/validate_llm_contract.py \
  --python output/llm-local/data/runtime/venv/bin/python
```

It substitutes synthetic CTC evidence, calls a loopback mock service, and validates
real protocol/artifact output, CTC refinement, coarse fallback, context-only
exclusion and cache-only replay. It performs no neural inference.

For interactive checks use a separate `LRC_ROLLER_DATA_DIR`. Verify the project directory remains empty after import, one complete project appears after saving, repeated saves do not copy audio again, and confirmation cancel/undo behave correctly in both browser and native shell. Generated local QA artifacts belong under ignored `output/`.

[Architecture](ARCHITECTURE.md) describes state and service contracts. [Release checklist](RELEASE.md) defines distribution acceptance.
