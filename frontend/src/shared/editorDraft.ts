let validate: (() => string | null) | null = null;
export type EditorRecovery = { mode: "text" | "paired"; texts: string[] };
let draft: EditorRecovery | null = null;
let flush: ((interactive?: boolean) => Promise<void>) | null = null;
export class EditorCommitCancelled extends Error {
    constructor() {
        super();
        this.name = "EditorCommitCancelled";
    }
}
export const EDITOR_DRAFT_CHANGED = "rollingpebble:editor-draft";
export const readEditorRecovery = () => draft;
export function setEditorRecovery(value: EditorRecovery | null) {
    if (JSON.stringify(value) === JSON.stringify(draft)) return;
    draft = value;
    window.dispatchEvent(new Event(EDITOR_DRAFT_CHANGED));
}
export function registerEditorCommit(commit: (interactive?: boolean) => Promise<void>) {
    flush = commit;
    return () => {
        if (flush === commit) flush = null;
    };
}
let committing: Promise<void> | null = null;
let prompting = false;
export const flushEditor = (interactive = true): Promise<void> => {
    if (committing) {
        return interactive && !prompting
            ? committing.catch(() => {}).then(() => flushEditor(true))
            : committing;
    }
    prompting = interactive;
    committing = Promise.resolve().then(() => flush?.(interactive)).finally(() => {
        committing = null;
    });
    return committing;
};

let continuing = false;
export async function afterEditorCommit(action: () => void | Promise<void>) {
    if (continuing) return false;
    continuing = true;
    try {
        await flushEditor();
        if (editorDraftError()) return false;
        await action();
        return true;
    } catch (error) {
        if (!(error instanceof EditorCommitCancelled)) throw error;
        return false;
    } finally {
        continuing = false;
    }
}

/** An uncommitted timestamp must not disappear on save or workspace navigation. */
export function registerEditorDraft(check: () => string | null) {
    validate = check;
    return () => {
        if (validate === check) validate = null;
    };
}
export const editorDraftError = () => validate?.() || null;
