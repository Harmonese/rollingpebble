import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/utils/textDownload.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const toasts = [], calls = [];
const exports = {};
new Function("require", "exports", code)(() => ({ toastPubSub: { pub: toast => toasts.push(toast) } }), exports);
const messages = { lrcSaved: "saved", lrcDownloadStarted: "started", lrcSaveFailed: "failed" };
let finish;
globalThis.window = {
    __TAURI_INTERNALS__: {
        invoke: (command, args) => {
            calls.push({ command, args });
            return new Promise(resolve => finish = resolve);
        },
    },
};
const text = "[ar:测试]\n[00:01.234]Hello";
const pending = exports.downloadText(text, "测试.lrc", messages);
assert.deepEqual(calls, [{ command: "save_lrc_file", args: { text, filename: "测试.lrc" } }]);
assert.equal(toasts.length, 0, "Do not announce success before the native file write finishes");
await exports.downloadText("duplicate", "duplicate.lrc", messages);
assert.equal(calls.length, 1, "Do not open duplicate save dialogs");
finish(true);
await pending;
assert.deepEqual(toasts.pop(), { type: "success", text: "saved" });
const cancelled = exports.downloadText(text, "cancel.lrc", messages);
finish(false);
await cancelled;
assert.equal(toasts.length, 0, "Cancellation must not produce a success toast");
window.__TAURI_INTERNALS__.invoke = async () => {
    throw Error("Cannot write");
};
await exports.downloadText(text, "error.lrc", messages);
assert.deepEqual(toasts.pop(), { type: "error", text: "failed" });

let clicked = false, removed = false, appended = false, blob, cleanup;
const nativeURL = globalThis.URL;
globalThis.URL = {
    createObjectURL: value => {
        blob = value;
        return "blob:test";
    },
    revokeObjectURL() {},
};
globalThis.document = {
    body: { appendChild: () => appended = true },
    createElement: () => ({
        click() {
            assert.ok(appended);
            assert.equal(this.href, "blob:test");
            assert.equal(this.download, "测试.lrc");
            clicked = true;
        },
        remove() {
            removed = true;
        },
    }),
};
globalThis.window = { setTimeout: callback => cleanup = callback };
await exports.downloadText(text, "测试.lrc", messages);
assert.ok(clicked && removed && cleanup);
assert.equal(await blob.text(), text);
assert.deepEqual(toasts.pop(), { type: "info", text: "started" });
globalThis.URL = nativeURL;
delete globalThis.window;
delete globalThis.document;
console.log(
    "LRC save: native selection, exact payload, write completion, cancellation, failure, duplicate clicks and browser fallback passed.",
);
