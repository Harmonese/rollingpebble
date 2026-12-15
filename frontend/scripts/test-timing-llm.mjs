import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const lang = JSON.parse(await readFile(new URL("../src/languages/zh-CN.json", import.meta.url), "utf8"));
async function load(path, imports) {
    const source = await readFile(new URL(path, import.meta.url), "utf8");
    const code = ts.transpileModule(source, {
        fileName: path,
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    const exports = {};
    new Function("require", "exports", code)(imports, exports);
    return exports;
}
const requests = [];
const api = await load("../src/shared/api/timingV2.ts", () => ({
    request: async (url, init) => requests.push({ url, init }),
}));
assert.equal(api.defaultTimingOptions.alignment_backend, "llm");
await api.saveTimingKey("http://localhost:1234/v1", "mock-key");
assert.deepEqual(JSON.parse(requests[0].init.body), { base_url: "http://localhost:1234/v1", api_key: "mock-key" });
assert.equal(requests[0].init.headers["X-RollingPebble-Client"], "auto-timing");
assert.ok(!requests[0].url.includes("mock-key"));
await api.rememberTimingBackend("llm");
assert.deepEqual(JSON.parse(requests[1].init.body), {
    auto_timing_v2_options: { alignment_backend: "llm", offline: false },
});
await api.rememberTimingBackend("whisper");
assert.deepEqual(JSON.parse(requests[2].init.body), {
    auto_timing_v2_options: { alignment_backend: "whisper", offline: true },
});
const jsx = (type, props) => ({ type, props });
const ui = await load("../src/features/roller/AutoTimingFields.tsx", name => {
    if (name === "react") return { useContext: () => ({ lang }) };
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (name.includes("ui/index")) {
        return { FormGrid: "FormGrid", CheckRow: "CheckRow", Button: "Button", SectionTitle: "SectionTitle" };
    }
    return {};
});
function nodes(value) {
    if (Array.isArray(value)) return value.flatMap(nodes);
    if (!value?.props) return [];
    return [value, ...nodes(value.props.children)];
}
let options = { ...api.defaultTimingOptions };
const backendChanges = [];
function render(settingsMode = false) {
    return nodes(ui.AutoTimingFields({
        at: {
            options,
            setOptions: next => {
                options = next;
            },
        },
        settingsMode,
        onBackendChange: backend => backendChanges.push(backend),
    }));
}
assert.ok(!render().some(node => node.type === "Button" && node.props.children === lang.timingV2.llmConnection),
    "connection setup belongs only to Settings");
const settingsUI = await load("../src/features/settings/sections/AutoTimingSettingsSection.tsx", name => {
    if (name === "react") return { useState: value => [value, () => {}] };
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (name.includes("runtimePreparation")) return { cachedPreparation: () => null };
    if (name.includes("TimingLLMConnection")) return { TimingLLMConnection: "Connection" };
    return {};
});
const section = settingsUI.AutoTimingSettingsSection({ title: "Auto Timing", lang, loaded: false,
    at: { options: { ...options, alignment_backend: "whisper" }, setOptions() {} } });
assert.ok(nodes(section).some(node => node.type === "Connection"), "Settings keeps the independent connection form even for Whisper");
const selector = render().find(node =>
    node.type === "select"
    && nodes(node).some(child => child.type === "option" && child.props.value === "llm")
);
selector.props.onChange({ target: { value: "llm" } });
assert.equal(options.alignment_backend, "llm");
assert.deepEqual(backendChanges, ["llm"]);
assert.equal(options.offline, false, "explicit LLM selection enables its API, never model downloads");
options.llm_base_url = "http://localhost:1234/v1";
options.llm_model = "test-model";
const settings = render(true);
assert.ok(!settings.some(node => node.type === "input" && node.props.type === "url"), "default/advanced fields do not duplicate connection settings");
assert.ok(!settings.some(node => node.type === "CheckRow" && node.props.title === lang.timingV2.previews));
const offline = settings.find(node => node.type === "CheckRow" && node.props.title === lang.timingV2.llmOffline);
offline.props.onChange(true);
assert.equal(options.offline, true);
selector.props.onChange({ target: { value: "whisper" } });
assert.equal(options.offline, true);
const retry = await load("../src/features/roller/retryEligibility.ts", () => api);
const old = { ...api.defaultTimingOptions };
old.offline = true;
for (const key of ["alignment_backend", "llm_base_url", "llm_model", "llm_timeout"]) delete old[key];
assert.ok(retry.timingOptionsEqual(old, { ...api.defaultTimingOptions, alignment_backend: "whisper", offline: true }), "historical Whisper retries retain compatibility");
assert.ok(!retry.timingOptionsEqual(old, api.defaultTimingOptions));
console.log("LLM timing: shared controls, explicit API/cache intent, scoped key API and historical retries passed.");
