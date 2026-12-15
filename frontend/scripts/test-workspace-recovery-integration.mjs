import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import React from "react";
import Renderer from "react-test-renderer";
import * as parser from "@lrc-maker/lrc-parser/build/esm/lrc-parser.js";
import ts from "typescript";

// Real React effects/reducers: the hook-only mocks cannot detect dependency feedback.
const events = new EventTarget();
globalThis.window = { __TAURI_INTERNALS__: {}, setTimeout, clearTimeout,
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events) };
globalThis.document = { addEventListener() {}, removeEventListener() {}, querySelector() { return null; } };
const prefState = { fixed: 2, spaceStart: 0, spaceEnd: 0, endOfLine: "\n" };
const trimOptions = { trimStart: true, trimEnd: true };
const lang = { ui: { restore: "Restore", discardChanges: "Discard", recoverWorkspace: "Recover" }, translation: {} };
const appContext = React.createContext({ lang, prefState, trimOptions });
const project = { project_id: "aaaaaaaaaaaa", source: "manual", lrclib_id: null, audio_name: null,
    metadata: { track: "Song", artist: "Artist", album: "", duration: 0 },
    metadata_sources: { track: "audio", artist: "audio", album: null },
    plain_lyrics: "Saved", synced_lyrics: "[00:01]Saved" };
let record, answer, missing, confirmations, clears, renders, workspace;
const mocks = { ...React, appContext,
    useConfirmDialog: () => async () => { confirmations++; return answer; },
    readRecovery: async () => record, clearRecovery: async () => { clears++; record = null; },
    recoveryAudio: async () => null, writeRecovery: async () => {},
    getProject: async () => { if (missing) throw Object.assign(new Error("Missing"), { status: 404 }); return project; },
    useEditorMetadataSetting: () => true, useAudioDurationEffect() {},
    loadProjectAudioForPlayback() {}, loadProjectAudioUrlForPlayback() {}, notifyProjectsChanged() {},
    PROJECTS_CHANGED_EVENT: "projects", readSessionNumber: () => 0, readLocalText: () => "", editorStorageKeys: {},
    writeSessionText() {}, writeLocalText() {} };
async function load(path, dependencies = {}) {
    const source = await readFile(new URL("../src/" + path, import.meta.url), "utf8");
    const exports = {};
    new Function("require", "exports", ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText)(name => name === "@lrc-maker/lrc-parser" ? parser : dependencies[name] || mocks, exports);
    return exports;
}
Object.assign(mocks, await load("domain/lyrics/translationDocument.ts"));
const engine = await load("domain/lyrics/useLyricsEngine.ts");
Object.assign(mocks, engine);
Object.assign(mocks, await load("domain/lyrics/lyricsDocument.ts", { "./useLyricsEngine.js": engine }));
Object.assign(mocks, await load("shared/editorDraft.ts"));
Object.assign(mocks, await load("shared/lrc.ts"));
Object.assign(mocks, await load("features/audio/audioMetadata.ts"));
Object.assign(mocks, await load("app/lyrics/useLyricsDocument.ts"));
const { useProjectWorkspace } = await load("app/projects/useProjectWorkspace.ts");
function SynchronizerEffect({ dispatch }) {
    if (++renders > 30) throw new Error("Recovery caused a synchronizer update loop");
    React.useEffect(() => {
        dispatch({ type: engine.ActionType.info,
            payload: { name: "tool", value: "Rolling Pebble https://github.com/Harmonese/rollingpebble" } });
    }, [dispatch]);
    return React.createElement("span", null, "synchronizer");
}
function Workspace() {
    workspace = useProjectWorkspace({ lang, prefState, trimOptions });
    return workspace.ready ? React.createElement(SynchronizerEffect, { dispatch: workspace.lyrics.dispatch }) : null;
}
for (const mode of ["empty", "saved", "restore", "discard", "missing-project"]) {
    answer = mode === "discard" ? "discard" : "confirm";
    missing = mode === "missing-project";
    confirmations = clears = renders = 0;
    record = mode === "empty" ? null : { version: 1, project_id: project.project_id, draft_id: "bbbbbbbbbbbb",
        dirty: mode !== "saved", audio_key: null, audio_name: null, editor: null,
        snapshot: { ...project, plain_lyrics: "Edited", synced_lyrics: "[00:01]Edited",
            lyric_document: { version: 1, source_lrc: "[00:01]Edited", target_language: "zh",
                lines: [{ id: "edited", text: "Edited", time: 1, translation: "修改", source_text: "Edited" }] } } };
    let tree;
    await Renderer.act(async () => {
        tree = Renderer.create(React.createElement(Workspace));
        await new Promise(resolve => setTimeout(resolve, 60));
    });
    assert.equal(workspace.ready, true, mode);
    assert.equal(workspace.recoveryError, false, mode);
    assert.ok(tree.toJSON(), mode + " must enter the editor");
    assert.ok(renders <= 5, mode + " must settle after metadata registration");
    assert.equal(confirmations, ["empty", "saved"].includes(mode) ? 0 : 1);
    assert.equal(clears, mode === "discard" || mode === "saved" ? 1 : 0);
    if (["restore", "missing-project"].includes(mode)) assert.equal(workspace.lyrics.state.lyric[0].translation, "修改");
    if (mode === "discard") assert.equal(workspace.lyrics.state.lyric[0].text, "Saved");
    if (mode === "missing-project") assert.equal(workspace.project, null);
    await Renderer.act(async () => tree.unmount());
}
console.log("React recovery integration: empty, saved, Restore, Discard and missing project settle without metadata loops.");
