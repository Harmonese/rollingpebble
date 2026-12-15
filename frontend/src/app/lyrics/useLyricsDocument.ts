import { parser } from "@lrc-maker/lrc-parser";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useAudioDurationEffect } from "../../domain/audio/useAudioTimeline.js";
import {
    convertTimeToTag,
    type LyricsDocumentAction,
    LyricsDocumentActionType,
    lyricsDocumentMeta,
    lyricsDocumentPlainText,
    lyricsDocumentSyncedText,
    useLyricsEngine,
} from "../../domain/lyrics/lyricsDocument.js";
import {
    hasTranslation,
    type LyricDocument,
    reconcileLines,
    restoreDocument,
} from "../../domain/lyrics/translationDocument.js";
import type { LyricsTrimOptions } from "../../domain/lyrics/types.js";
import { useEditorMetadataSetting } from "../../hooks/useEditorMetadataSetting.js";
import type { MetadataSources, ProjectModel } from "../../shared/api/types.js";
import { appContext } from "../../shared/appContext.js";
import { editorDraftError, setEditorRecovery } from "../../shared/editorDraft.js";
import { buildImportTextFromProject } from "../../shared/lrc.js";
import {
    editorStorageKeys,
    readLocalText,
    readSessionNumber,
    writeLocalText,
    writeSessionText,
} from "../../storage/browserStorage.js";
import { useConfirmDialog } from "../../ui/ConfirmDialog.js";

const desktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const fields = { ti: "track", ar: "artist", al: "album" } as const;

function fixedValue(value: unknown): Fixed {
    return value === 0 || value === 1 || value === 2 || value === 3 ? value : 3;
}

export function useLyricsDocument(args: {
    trimOptions: LyricsTrimOptions;
    prefState: unknown;
    provenance?: { source: string; lrclib_id: number | null };
}) {
    const includeMetadataTags = useEditorMetadataSetting();
    const { lang } = useContext(appContext);
    const confirm = useConfirmDialog();
    const [state, rawDispatch] = useLyricsEngine(() => ({
        text: desktop ? "" : readLocalText(editorStorageKeys.lyric, editorStorageKeys.empty),
        options: args.trimOptions,
        select: readSessionNumber(editorStorageKeys.selectIndex, 0),
    }));

    const [metadataSources, setMetadataSources] = useState<MetadataSources>(() =>
        Object.fromEntries(
            Object.entries(fields).filter(([tag]) => state.info.has(tag)).map(([, key]) => [key, "manual"]),
        )
    );
    const resolvedSources = state.documentContext?.sources as MetadataSources | undefined || metadataSources;
    const current = useRef({ state, metadataSources: resolvedSources });
    current.current = { state, metadataSources: resolvedSources };
    const updateSources = useCallback((sources: MetadataSources, record = true) => {
        current.current.metadataSources = sources;
        setMetadataSources(sources);
        if (record) {
            rawDispatch({
                type: LyricsDocumentActionType.transaction,
                payload: {
                    actions: [],
                    before: { ...current.current.state.documentContext, sources: resolvedSources },
                    context: { ...current.current.state.documentContext, sources },
                },
            });
        }
    }, [rawDispatch, resolvedSources]);
    useEffect(() => {
        if (state.documentContext?.sources) updateSources(state.documentContext.sources as MetadataSources, false);
    }, [state.documentContext, updateSources]);
    const applyAction = useCallback((action: LyricsDocumentAction) => {
        if (action.type !== LyricsDocumentActionType.parse && action.type !== LyricsDocumentActionType.info) {
            rawDispatch(action);
            return;
        }
        const before = {
            provenance: args.provenance,
            ...current.current.state.documentContext,
            sources: current.current.metadataSources,
        };
        const sources = { ...current.current.metadataSources };
        if (action.type === LyricsDocumentActionType.info) {
            const key = fields[action.payload.name as keyof typeof fields];
            if (key) sources[key] = "manual";
        } else if (action.type === LyricsDocumentActionType.parse) {
            const next = parser(action.payload.text, action.payload.options).info;
            for (const [tag, key] of Object.entries(fields)) {
                const before = current.current.state.info.get(tag) || "";
                const after = next.get(tag) ?? (action.payload.preserveMetadata ? before : "");
                if (action.payload.metadataOrigin === "lyrics") {
                    if (
                        sources[key] !== "manual"
                        && (next.has(tag) || new RegExp("\\[" + tag + ":").test(action.payload.text))
                    ) {
                        sources[key] = "lyrics";
                    }
                } else if (before !== after) sources[key] = "manual";
            }
        }
        if (Object.values(fields).some(key => sources[key] !== current.current.metadataSources[key])) {
            updateSources(sources, false);
        }
        const protectedInfo = current.current.state.info;
        const actions: LyricsDocumentAction[] = [action];
        if (action.type === LyricsDocumentActionType.parse && action.payload.metadataOrigin === "lyrics") {
            for (const [tag, key] of Object.entries(fields)) {
                if (sources[key] === "manual") {
                    actions.push({
                        type: LyricsDocumentActionType.info,
                        payload: { name: tag, value: protectedInfo.get(tag) || "" },
                    });
                }
            }
            for (const [tag, key] of Object.entries(fields)) {
                if (sources[key] !== "manual" && new RegExp("\\[" + tag + ":\\s*\\]").test(action.payload.text)) {
                    actions.push({ type: LyricsDocumentActionType.info, payload: { name: tag, value: "" } });
                }
            }
        }
        rawDispatch({
            type: LyricsDocumentActionType.transaction,
            payload: {
                actions,
                before,
                context: {
                    ...before,
                    sources,
                    ...(action.type === LyricsDocumentActionType.parse && action.payload.metadataOrigin === "lyrics"
                        ? { provenance: { source: "local file", lrclib_id: null } }
                        : {}),
                },
            },
        });
    }, [rawDispatch, updateSources, args.provenance]);

    const guarded = useRef(false);
    const dispatch = useCallback(async (action: LyricsDocumentAction): Promise<boolean> => {
        if (action.type === LyricsDocumentActionType.parse && editorDraftError()) return false;
        if (
            [
                LyricsDocumentActionType.undoDocument,
                LyricsDocumentActionType.redoDocument,
                LyricsDocumentActionType.undoMarkedLine,
                LyricsDocumentActionType.undoParse,
            ].includes(action.type)
        ) {
            rawDispatch(action);
            return true;
        }
        if (
            action.type !== LyricsDocumentActionType.parse || action.payload.undoable
            || !hasTranslation(current.current.state.lyric)
        ) {
            applyAction(action);
            if (action.type === LyricsDocumentActionType.parse) setEditorRecovery(null);
            return true;
        }
        if (guarded.current) return false;
        const captured = current.current.state;
        const lost = action.payload.preserveTranslation
            ? reconcileLines(captured.lyric, parser(action.payload.text, action.payload.options).lyric).lost
            : captured.lyric.filter(line => line.translation).length;
        if (!lost) {
            applyAction(action);
            setEditorRecovery(null);
            return true;
        }
        guarded.current = true;
        try {
            const choice = await confirm({ message: lang.translation.clearAffected.replace("{count}", String(lost)) });
            if (choice === "confirm" && current.current.state.lyric === captured.lyric) {
                applyAction({ ...action, payload: { ...action.payload, undoable: true } });
                setEditorRecovery(null);
                return true;
            }
            return false;
        } finally {
            guarded.current = false;
        }
    }, [applyAction, confirm, lang.translation.clearAffected]);

    const importText = useCallback(
        async (
            text: string,
            preserveMetadata = false,
            force = false,
            origin: "lyrics" | "manual" = "lyrics",
            options: {
                preserveTranslation?: boolean;
                confirmed?: boolean;
                info?: Record<string, string>;
                provenance?: { source: string; lrclib_id: number | null };
            } = {},
        ) => {
            if (editorDraftError()) return false;
            const captured = current.current.state;
            const lost = options.preserveTranslation
                ? reconcileLines(captured.lyric, parser(text, args.trimOptions).lyric).lost
                : captured.lyric.filter(line => line.translation).length;
            if (!force && !options.confirmed && lost) {
                if (
                    await confirm({
                            message: options.preserveTranslation
                                ? lang.translation.clearAffected.replace("{count}", String(lost))
                                : lang.translation.replaceDocument,
                        }) !== "confirm"
                    || current.current.state.lyric !== captured.lyric
                ) return false;
            }
            const info = parser(text, args.trimOptions).info;
            const previousSources = current.current.metadataSources;
            const sources = preserveMetadata || origin === "manual" ? { ...previousSources } : {};
            for (const [tag, key] of Object.entries(fields)) {
                if (!force && origin === "lyrics" && previousSources[key] === "manual") sources[key] = "manual";
                else if (origin === "manual") {
                    if ((captured.info.get(tag) || "") !== (info.get(tag) || "")) sources[key] = "manual";
                } else if (info.has(tag) || new RegExp("\\[" + tag + ":").test(text)) sources[key] = "lyrics";
            }
            updateSources(sources, false);
            const actions: LyricsDocumentAction[] = [{
                type: LyricsDocumentActionType.parse,
                payload: {
                    text,
                    options: args.trimOptions,
                    preserveMetadata,
                    preserveTranslation: options.preserveTranslation,
                    undoable: !force,
                },
            }];
            for (const [tag, key] of Object.entries(fields)) {
                if (!force && origin === "lyrics" && previousSources[key] === "manual") {
                    actions.push({
                        type: LyricsDocumentActionType.info,
                        payload: { name: tag, value: captured.info.get(tag) || "" },
                    });
                } else if (new RegExp("\\[" + tag + ":\\s*\\]").test(text) && !info.get(tag)) {
                    actions.push({ type: LyricsDocumentActionType.info, payload: { name: tag, value: "" } });
                }
            }
            for (const [name, value] of Object.entries(options.info || {})) {
                actions.push({ type: LyricsDocumentActionType.info, payload: { name, value } });
            }
            rawDispatch({
                type: LyricsDocumentActionType.transaction,
                payload: {
                    actions,
                    reset: force,
                    before: { provenance: args.provenance, ...captured.documentContext, sources: previousSources },
                    context: {
                        sources,
                        provenance: options.provenance || (force
                            ? { source: "manual", lrclib_id: null }
                            : captured.documentContext?.provenance),
                    },
                },
            });
            setEditorRecovery(null);
            return true;
        },
        [rawDispatch, args.trimOptions, args.provenance, updateSources, confirm, lang.translation],
    );

    const importProject = useCallback((project: ProjectModel) => {
        rawDispatch({
            type: LyricsDocumentActionType.parse,
            payload: { text: buildImportTextFromProject(project), options: args.trimOptions },
        });
        const lines = restoreDocument(
            project.lyric_document,
            project.synced_lyrics,
            parser(buildImportTextFromProject(project), args.trimOptions).lyric,
        );
        if (lines) {
            rawDispatch({
                type: LyricsDocumentActionType.restoreTranslation,
                payload: { lines, target: project.lyric_document!.target_language },
            });
        }
        updateSources(
            Object.fromEntries(
                Object.values(fields).map(key => [
                    key,
                    project.metadata_sources && Object.prototype.hasOwnProperty.call(project.metadata_sources, key)
                        ? project.metadata_sources[key]
                        : (project.metadata[key] ? "manual" : null),
                ]),
            ),
            false,
        );
        rawDispatch({
            type: LyricsDocumentActionType.transaction,
            payload: {
                actions: [],
                reset: true,
                context: {
                    sources: Object.fromEntries(
                        Object.values(fields).map(
                            key => [
                                key,
                                project.metadata_sources
                                    && Object.prototype.hasOwnProperty.call(project.metadata_sources, key)
                                    ? project.metadata_sources[key]
                                    : (project.metadata[key] ? "manual" : null),
                            ],
                        ),
                    ),
                    provenance: { source: project.source, lrclib_id: project.lrclib_id ?? null },
                },
            },
        });
    }, [rawDispatch, args.trimOptions, updateSources]);

    useEffect(() => {
        if (desktop) return;
        try {
            const saved = JSON.parse(localStorage.getItem("rollingpebble.lyric-document") || "null") as
                | LyricDocument
                | null;
            const source = readLocalText(editorStorageKeys.lyric, editorStorageKeys.empty);
            const lines = restoreDocument(saved, source, current.current.state.lyric);
            if (lines) {
                rawDispatch({
                    type: LyricsDocumentActionType.restoreTranslation,
                    payload: { lines, target: saved!.target_language },
                });
            }
        } catch { /* Invalid recovery data must never bind translations to unrelated lyrics. */ }
    }, [rawDispatch]);

    useAudioDurationEffect(
        useCallback((duration) => {
            if (!Number.isFinite(duration) || duration <= 0) return;
            rawDispatch({
                type: LyricsDocumentActionType.info,
                payload: {
                    name: "length",
                    value: convertTimeToTag(duration, fixedValue((args.prefState as { fixed?: number }).fixed), false),
                },
            });
        }, [rawDispatch, args.prefState]),
    );

    useEffect(() => {
        const saveState = (): void => {
            if (desktop) return;
            const source = lyricsDocumentSyncedText(state, args.prefState, includeMetadataTags);
            localStorage.setItem(
                "rollingpebble.lyric-document",
                JSON.stringify({
                    version: 1,
                    source_lrc: source,
                    target_language: state.targetLanguage || "",
                    lines: state.lyric,
                }),
            );
            writeLocalText(
                editorStorageKeys.lyric,
                lyricsDocumentSyncedText(state, args.prefState, includeMetadataTags),
            );
            writeSessionText(editorStorageKeys.selectIndex, state.selectIndex.toString());
        };
        const onVisibilitychange = () => {
            if (document.hidden) saveState();
        };
        document.addEventListener("visibilitychange", onVisibilitychange);
        window.addEventListener("beforeunload", saveState);
        return () => {
            document.removeEventListener("visibilitychange", onVisibilitychange);
            window.removeEventListener("beforeunload", saveState);
        };
    }, [state, args.prefState, includeMetadataTags]);

    return {
        state,
        dispatch,
        rawDispatch,
        metadataSources: resolvedSources,
        updateSources,
        includeMetadataTags,
        importText,
        importProject,
        editorMeta: lyricsDocumentMeta(state),
        plainLyrics: lyricsDocumentPlainText(state),
        syncedLyrics: lyricsDocumentSyncedText(state, args.prefState, includeMetadataTags),
        document: {
            version: 1,
            source_lrc: lyricsDocumentSyncedText(state, args.prefState, includeMetadataTags),
            target_language: state.targetLanguage || "",
            lines: state.lyric,
        } as LyricDocument,
    };
}
