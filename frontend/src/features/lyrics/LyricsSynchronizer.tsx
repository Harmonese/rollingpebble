import SSK from "#const/session_key.json" with { type: "json" };
import STRINGS from "#const/strings.json" with { type: "json" };
import { memo, useCallback, useContext, useEffect, useRef, useState } from "react";
import {
    convertTimeToTag,
    formatText,
    type LyricsDocumentAction as Action,
    LyricsDocumentActionType as ActionType,
    type LyricsDocumentLine as ILyric,
    type LyricsDocumentState as IState,
} from "../../domain/lyrics/lyricsDocument.js";
import { useKeyBindings } from "../../hooks/useKeyBindings.js";
import { appContext, AppContextBits } from "../../shared/appContext.js";
import type { PreferenceState as PrefState } from "../../shared/preferences.js";
import { readSessionText, writeSessionText } from "../../storage/browserStorage.js";
import { InputAction } from "../../utils/input-action.js";
import { isKeyboardElement } from "../../utils/is-keyboard-element.js";
import { getMatchedAction } from "../../utils/keybindings.js";
import { blocksSynchronizerKeys, lyricMarkKey, synchronizerCommand } from "../../utils/lyricMarkKeys.js";
import { usePlayback } from "../audio/usePlayback.js";
import { AsidePanel } from "./parts/AsidePanel.js";
import { PlaybackCursor } from "./parts/PlaybackCursor.js";
import { SyncMode } from "./syncMode.js";

const SpaceButton: React.FC<{ sync: () => void; label: string; disabled?: boolean }> = ({ sync, label, disabled }) => {
    return (
        <button
            className="space-button"
            type="button"
            aria-label={label}
            title={label}
            onClick={sync}
            disabled={disabled}
        >
            {label}
        </button>
    );
};

interface ISynchronizerProps {
    state: IState;
    dispatch: React.Dispatch<Action>;
    readOnly?: boolean;
    showTranslation?: boolean;
}

export const LyricsSynchronizer: React.FC<ISynchronizerProps> = (
    { state, dispatch, readOnly = false, showTranslation = true },
) => {
    const audio = usePlayback();
    const externalActive = audio.external;
    const externalRead = useCallback(() => audio.ready ? audio.currentTime : undefined, [audio]);
    const externalDuration = audio.duration;
    const stamp = useCallback(() => audio.stamp(), [audio]);
    const locked = useRef(readOnly);
    locked.current = readOnly;
    const self = useRef(Symbol(LyricsSynchronizer.name));

    const { selectIndex, currentIndex: highlightIndex, lyric } = state;

    const { prefState, lang } = useContext(appContext, AppContextBits.prefState | AppContextBits.lang);
    const keyBindings = useKeyBindings();

    useEffect(() => {
        if (readOnly) return;
        dispatch({
            type: ActionType.info,
            payload: {
                name: "tool",
                value: "Rolling Pebble https://github.com/Harmonese/rollingpebble",
            },
        });
    }, [dispatch, lang, readOnly]);

    const [syncMode, setSyncMode] = useState(() =>
        readSessionText(SSK.syncMode) === SyncMode.highlight.toString() ? SyncMode.highlight : SyncMode.select
    );

    useEffect(() => {
        writeSessionText(SSK.syncMode, syncMode.toString());
    }, [syncMode]);

    const ul = useRef<HTMLUListElement>(null);

    const [selectionRequest, setSelectionRequest] = useState(0);
    const handledSelectionRequest = useRef(0);
    const needScrollLine = selectIndex === lyric.length ? selectIndex : {
        [SyncMode.select]: selectIndex,
        [SyncMode.highlight]: highlightIndex,
    }[syncMode];

    useEffect(() => {
        if (readOnly) return;
        const line = ul.current?.children[needScrollLine];
        if (line !== undefined) {
            line.scrollIntoView({
                behavior: "smooth",
                block: "center",
                inline: "center",
            });
        }
    }, [needScrollLine, readOnly]);

    useEffect(() => {
        if (selectionRequest === handledSelectionRequest.current) return;
        handledSelectionRequest.current = selectionRequest;
        ul.current?.children[selectIndex]?.scrollIntoView({ block: "center", behavior: "smooth" });
    }, [selectionRequest, selectIndex]);

    useEffect(() => {
        if (readOnly) return;
        dispatch({ type: ActionType.refresh, payload: externalActive ? externalRead?.() ?? -1 : audio.currentTime });
    }, [lyric, dispatch, audio, readOnly, externalActive, externalRead]);

    useEffect(() => {
        if (readOnly) return;
        return audio.subscribe(self.current, (time) => {
            dispatch({ type: ActionType.refresh, payload: time ?? -1 });
        });
    }, [audio, dispatch, readOnly, externalActive]);

    const sync = useCallback(() => {
        const time = stamp();
        if (locked.current || time === undefined) {
            return;
        }

        dispatch({
            type: ActionType.next,
            payload: time,
        });
    }, [dispatch, stamp]);

    const adjust = useCallback(
        (ev: KeyboardEvent | React.MouseEvent, offset: number, index: number) => {
            const duration = externalActive ? externalDuration : audio.duration;
            if (locked.current || !duration || !audio.ready) {
                return;
            }

            const selectTime = lyric[index]?.time;

            if (selectTime === undefined) {
                return;
            }

            dispatch({
                type: ActionType.time,
                payload: audio.step(ev, offset, selectTime),
            });
        },
        [audio, dispatch, lyric, externalActive, externalDuration],
    );

    const insertMarked = useCallback((slot: number) => {
        const time = stamp();
        if (locked.current || time === undefined) return;
        dispatch({ type: ActionType.insertMarkedLine, payload: { slot, time } });
    }, [stamp, dispatch]);

    useEffect(() => {
        if (readOnly) return;
        function onKeydown(ev: KeyboardEvent): void {
            if (ev.defaultPrevented) return;
            if (locked.current) return;
            if (isKeyboardElement(ev.target)) {
                return;
            }

            if (blocksSynchronizerKeys(ev.target)) return;
            const markKey = lyricMarkKey(ev);
            if (markKey) {
                ev.preventDefault();
                if (!ev.repeat) {
                    if (markKey.action === "insert") insertMarked(markKey.slot);
                    else if (markKey.action === "unmark") {
                        dispatch({ type: ActionType.unmarkLine, payload: { slot: markKey.slot } });
                    } else dispatch({ type: ActionType.markLine, payload: { slot: markKey.slot } });
                }
                return;
            }
            const command = synchronizerCommand(ev);
            if (command) {
                ev.preventDefault();
                if (!ev.repeat) {
                    if (command === "selectPlaying") {
                        const time = externalActive ? externalRead?.() : audio.currentTime;
                        if (time === undefined || !lyric.some((line) => line.time !== undefined && line.time <= time)) {
                            return;
                        }
                        dispatch({ type: ActionType.selectPlaying, payload: time });
                        setSelectionRequest((value) => value + 1);
                    } else {
                        dispatch({
                            type: command === "deleteLine" ? ActionType.deleteLine : ActionType.undoMarkedLine,
                            payload: undefined,
                        });
                    }
                }
                return;
            }
            const action = getMatchedAction(ev, keyBindings);

            switch (action) {
                case InputAction.Sync:
                    ev.preventDefault();
                    sync();
                    break;
                case InputAction.DeleteTime:
                    ev.preventDefault();
                    dispatch({ type: ActionType.deleteTime, payload: undefined });
                    break;
                case InputAction.ResetOffset:
                    ev.preventDefault();
                    adjust(ev, 0, selectIndex);
                    break;
                case InputAction.DecreaseOffset:
                    ev.preventDefault();
                    adjust(ev, -0.5, selectIndex);
                    break;
                case InputAction.IncreaseOffset:
                    ev.preventDefault();
                    adjust(ev, 0.5, selectIndex);
                    break;
                case InputAction.PrevLine:
                    ev.preventDefault();
                    dispatch({ type: ActionType.select, payload: (index) => index - 1 });
                    break;
                case InputAction.NextLine:
                    ev.preventDefault();
                    dispatch({ type: ActionType.select, payload: (index) => index + 1 });
                    break;
                case InputAction.FirstLine:
                    ev.preventDefault();
                    dispatch({ type: ActionType.select, payload: () => 0 });
                    break;
                case InputAction.LastLine:
                    ev.preventDefault();
                    dispatch({ type: ActionType.select, payload: () => Infinity });
                    break;
                case InputAction.PageUp:
                    ev.preventDefault();
                    dispatch({ type: ActionType.select, payload: (index) => index - 10 });
                    break;
                case InputAction.PageDown:
                    ev.preventDefault();
                    dispatch({ type: ActionType.select, payload: (index) => index + 10 });
                    break;
            }
        }

        document.addEventListener("keydown", onKeydown);

        return (): void => {
            document.removeEventListener("keydown", onKeydown);
        };
    }, [
        adjust,
        dispatch,
        keyBindings,
        selectIndex,
        sync,
        insertMarked,
        lyric,
        audio,
        readOnly,
        externalActive,
        externalRead,
    ]);

    const onLineClick = useCallback(
        (ev: React.MouseEvent<HTMLUListElement & HTMLLIElement>) => {
            ev.stopPropagation();

            const target = ev.target as HTMLElement;

            if (target.classList.contains("line")) {
                const lineKey = Number.parseInt(target.dataset.key!, 10) || 0;

                dispatch({ type: ActionType.select, payload: () => lineKey });
            }
        },
        [dispatch],
    );

    const onLineDoubleClick = useCallback(
        (ev: React.MouseEvent<HTMLUListElement | HTMLLIElement>) => {
            ev.stopPropagation();

            if (locked.current || !audio.ready) {
                return;
            }

            const target = ev.target as HTMLElement;

            if (target.classList.contains("line")) {
                const key = Number.parseInt(target.dataset.key!, 10);

                adjust(ev, 0, key);
            }
        },
        [adjust, audio, externalActive],
    );

    const LyricLineIter = useCallback(
        (line: Readonly<ILyric>, index: number, lines: readonly ILyric[]) => {
            const select = index === selectIndex;
            const highlight = !readOnly && index === highlightIndex;
            const markNumber = state.marks.findIndex((mark) => mark.text === line.text) + 1;
            const error = index > 0 && lines[index].time! <= lines[index - 1].time!;

            const className = Object.entries({
                line: true,
                select,
                highlight,
                marked: markNumber > 0,
                error,
            })
                .reduce<string[]>((p, [name, value]) => {
                    if (value) {
                        p.push(name);
                    }
                    return p;
                }, [])
                .join(STRINGS.space);

            return (
                <LyricLine
                    key={index}
                    index={index}
                    className={className}
                    line={line}
                    showTranslation={showTranslation}
                    staleLabel={lang.translation.stale}
                    select={select}
                    readOnly={readOnly}
                    markNumber={markNumber}
                    markLabel={lang.ui.lyricMarks}
                    prefState={prefState}
                />
            );
        },
        [
            selectIndex,
            highlightIndex,
            prefState,
            state.marks,
            lang.ui.lyricMarks,
            readOnly,
            showTranslation,
            lang.translation.stale,
        ],
    );

    const ulClassName = !readOnly && prefState.screenButton ? "lyric-list on-screen-button" : "lyric-list";

    return (
        <>
            <ul ref={ul} className={ulClassName} onClickCapture={onLineClick} onDoubleClickCapture={onLineDoubleClick}>
                {state.lyric.map(LyricLineIter)}
                {!readOnly && (
                    <li
                        data-key={state.lyric.length}
                        className={`line line-placeholder${selectIndex === state.lyric.length ? " select" : ""}`}
                    >
                        {selectIndex === state.lyric.length && <PlaybackCursor fixed={prefState.fixed} />}
                    </li>
                )}
            </ul>
            {!readOnly && (
                <AsidePanel
                    syncMode={syncMode}
                    setSyncMode={setSyncMode}
                    state={state}
                    prefState={prefState}
                />
            )}
            {!readOnly && prefState.screenButton && (
                <SpaceButton sync={sync} label={lang.ui.spaceKey} disabled={!audio.ready} />
            )}
        </>
    );
};

interface ILyricLineProps {
    showTranslation: boolean;
    staleLabel: string;
    line: ILyric;
    index: number;
    select: boolean;
    readOnly: boolean;
    markNumber: number;
    markLabel: string;
    className: string;
    prefState: PrefState;
}

const LyricLine: React.FC<ILyricLineProps> = memo(
    ({ line, index, select, readOnly, markNumber, markLabel, className, prefState, showTranslation, staleLabel }) => {
        const lineTime = convertTimeToTag(line.time, prefState.fixed);

        const lineText = formatText(line.text, prefState.spaceStart, prefState.spaceEnd);

        return (
            <li key={index} data-key={index} className={className}>
                {select && !readOnly && <PlaybackCursor fixed={prefState.fixed} />}
                {markNumber > 0 && (
                    <span
                        className="ui-button ui-button-primary lyric-mark-number line-mark-indicator"
                        title={`${markLabel} ${markNumber}`}
                        aria-label={`${markLabel} ${markNumber}`}
                    >
                        {markNumber}
                    </span>
                )}
                <time className="line-time">{lineTime}</time>
                <span className="line-text">
                    {lineText}
                    {showTranslation && line.translation && (
                        <span className="line-translation">
                            {line.translation}
                            {line.source_text !== line.text && <small>· {staleLabel}</small>}
                        </span>
                    )}
                </span>
            </li>
        );
    },
    (prev, next) => {
        return prev.line === next.line
            && prev.showTranslation === next.showTranslation && prev.staleLabel === next.staleLabel
            && prev.index === next.index
            && prev.select === next.select
            && prev.readOnly === next.readOnly
            && prev.markNumber === next.markNumber
            && prev.markLabel === next.markLabel
            && prev.className === next.className
            && prev.prefState.fixed === next.prefState.fixed
            && prev.prefState.spaceStart === next.prefState.spaceStart
            && prev.prefState.spaceEnd === next.prefState.spaceEnd;
    },
);
