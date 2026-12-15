import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

globalThis.window = { dispatchEvent() {} };
const module = {};
new Function(
    "exports",
    ts.transpileModule(
        await readFile(new URL("../src/shared/editorDraft.ts", import.meta.url), "utf8"),
        { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
    ).outputText,
)(module);
const {
    afterEditorCommit,
    flushEditor,
    registerEditorCommit,
    EditorCommitCancelled,
    readEditorRecovery,
    setEditorRecovery,
} = module;
let resolve, calls = 0, entered = 0;
registerEditorCommit(async () => {
    calls++;
    await new Promise(done => {
        resolve = done;
    });
});
const first = afterEditorCommit(() => {
    entered++;
});
await Promise.resolve();
assert.equal(entered, 0, "Navigation must await confirmation/commit");
assert.equal(
    await afterEditorCommit(() => {
        entered++;
    }),
    false,
    "Repeated clicks must not toggle twice",
);
resolve();
assert.equal(await first, true);
assert.equal(entered, 1);
assert.equal(calls, 1);
setEditorRecovery({ mode: "text", texts: ["Uncommitted replacement"] });
registerEditorCommit(async () => {
    throw new EditorCommitCancelled();
});
assert.equal(
    await afterEditorCommit(() => {
        entered++;
    }),
    false,
);
assert.equal(entered, 1);
assert.equal(readEditorRecovery().texts[0], "Uncommitted replacement", "Cancel must retain raw edits");
let prompts = 0;
registerEditorCommit(async interactive => {
    if (!interactive) throw new EditorCommitCancelled();
    prompts++;
    setEditorRecovery(null);
});
await assert.rejects(flushEditor(false), EditorCommitCancelled);
assert.equal(prompts, 0, "Autosave must not open destructive prompts");
assert.equal(
    await afterEditorCommit(() => {
        entered++;
    }),
    true,
);
assert.equal(prompts, 1);
assert.equal(entered, 2);
assert.equal(readEditorRecovery(), null);
console.log(
    "Editor commit: awaited continuation, cancellation, draft retention, duplicate clicks and silent autosave passed.",
);

// Exercise the real Editor toggle and commit registration without a browser.
let slots = [], cursor = 0, effects = [], resolveChoice;
const react = {
    useContext: () => ({
        trimOptions: {},
        prefState: {},
        lang: {
            ui: {},
            translation: {
                title: "Translation",
                clearAffected: "Clear {count}?",
            },
        },
    }),
    useRef: value => slots[cursor++] ??= { current: value },
    useState(value) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = typeof value === "function" ? value() : value;
        return [slots[i], next => {
            slots[i] = typeof next === "function" ? next(slots[i]) : next;
        }];
    },
    useEffect(fn, deps) {
        const i = cursor++;
        if (!slots[i] || deps.some((v, j) => v !== slots[i].deps[j])) {
            slots[i]?.cleanup?.();
            slots[i] = { deps };
            effects.push(() => {
                slots[i].cleanup = fn();
            });
        }
    },
    useCallback: fn => fn,
    useMemo: fn => fn(),
};
const jsx = (type, props) => ({ type, props });
window.addEventListener = () => {};
window.removeEventListener = () => {};
globalThis.document = { activeElement: null };
const editorModule = {};
const editorSource = await readFile(new URL("../src/features/lyrics/LyricsEditor.tsx", import.meta.url), "utf8");
let lyricState = { lyric: [{ id: "old", text: "Old", translation: "旧" }], info: new Map() };
new Function(
    "require",
    "exports",
    ts.transpileModule(editorSource, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText,
)(name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
    if (name === "react-dom") return { flushSync: fn => fn() };
    if (name.includes("editorDraft")) return module;
    if (name.includes("ConfirmDialog")) {
        return {
            useConfirmDialog: () => () =>
                new Promise(resolve => {
                    resolveChoice = resolve;
                }),
        };
    }
    if (name.includes("translationDocument")) return { reconcileLines: () => ({ lost: 1 }) };
    if (name === "@lrc-maker/lrc-parser") return { parser: () => ({ lyric: [{ text: "New" }] }) };
    if (name.includes("lyricsDocument")) {
        return {
            LyricsDocumentActionType: { parse: "parse" },
            lyricsDocumentSyncedText: () => "Old",
        };
    }
    if (name.includes("lyricsFileName")) return { lrcFileName: () => "test.lrc" };
    if (name.includes("browserStorage")) return { readSessionText: () => null };
    if (name.includes("TranslationEditor")) return { TranslationEditor: "paired-editor" };
    return { default: {} };
}, editorModule);
const nodes = tree =>
    !tree || typeof tree !== "object" ? [] : [tree, ...[tree.props?.children].flat(Infinity).flatMap(nodes)];
function renderEditor() {
    cursor = 0;
    effects = [];
    const tree = editorModule.LyricsEditor({
        lrcState: lyricState,
        lrcDispatch: () => {
            lyricState = { ...lyricState, lyric: [{ id: "new", text: "New" }] };
        },
        translation: {},
    });
    const input = nodes(tree).find(n => n.type === "textarea");
    if (input) input.props.ref.current = { value: "New", selectionStart: 0, selectionEnd: 0 };
    effects.forEach(fn => fn());
    return tree;
}
setEditorRecovery(null);
let tree = renderEditor();
const input = nodes(tree).find(n => n.type === "textarea");
assert.equal(input.props.onBlur, undefined, "Blur must not open the decision before the click");
input.props.onChange({ target: { value: "New" } });
nodes(tree).find(n => n.props?.title === "Translation").props.onClick();
await new Promise(resolve => setImmediate(resolve));
assert.equal(slots[0], false);
resolveChoice("confirm");
await new Promise(resolve => setImmediate(resolve));
tree = renderEditor();
assert.ok(nodes(tree).some(n => n.type === "paired-editor"), "Confirmation must complete the original toggle");
assert.equal(readEditorRecovery(), null);
assert.equal(nodes(tree).some(n => n.props?.children === "Undo lyrics change"), false);
console.log("Editor toggle: first click waits for confirmation and opens the paired view without a second click.");
slots[0] = false;
lyricState = { lyric: [{ id: "old", text: "Old", translation: "旧" }], info: new Map() };
tree = renderEditor();
setEditorRecovery({ mode: "text", texts: ["New"] });
nodes(tree).find(n => n.props?.title === "Translation").props.onClick();
await new Promise(resolve => setImmediate(resolve));
resolveChoice("cancel");
await new Promise(resolve => setImmediate(resolve));
assert.equal(slots[0], false);
assert.equal(lyricState.lyric[0].translation, "旧");
assert.equal(readEditorRecovery().texts[0], "New");
console.log("Editor toggle cancellation retains the original document, unfinished text and current view.");
