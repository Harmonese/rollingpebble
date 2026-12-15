import SSK from "#const/session_key.json" with { type: "json" };
import { useCallback, useContext, useEffect, useReducer, useRef } from "react";
import { AudioPlayer } from "../features/audio/AudioPlayer.js";
import { useExternalPlayer } from "../features/audio/ExternalPlayer.js";
import { usePlayback } from "../features/audio/usePlayback.js";
import { useAudio } from "../hooks/useAudio.js";
import { useKeyBindings } from "../hooks/useKeyBindings.js";
import { appContext, AppContextBits } from "../shared/appContext.js";
import { AUDIO_DECODE_WORKER_ERROR, AUDIO_UNSUPPORTED_ERROR, prepareAudioFile } from "../shared/audioDecode.js";
import { audioElementContext } from "../shared/audioElementContext.js";
import { LOAD_PROJECT_AUDIO_EVENT, type ProjectAudioLoadDetail } from "../shared/audioEvents.js";
import { AudioActionType, audioStatePubSub, currentTimePubSub } from "../shared/audioPlaybackEvents.js";
import { stepPlaybackRate } from "../shared/playbackRate.js";
import { removeSessionText, writeSessionText } from "../storage/browserStorage.js";
import { toastPubSub } from "../ui/Toast.js";
import { InputAction } from "../utils/input-action.js";
import { getMatchedAction } from "../utils/keybindings.js";
import { blocksSynchronizerKeys } from "../utils/lyricMarkKeys.js";

export const Footer: React.FC = () => {
    const { prefState, lang } = useContext(appContext, AppContextBits.lang | AppContextBits.builtInAudio);
    const keyBindings = useKeyBindings();
    const audio = useAudio();
    const playback = usePlayback();
    const externalActive = Boolean(useExternalPlayer()?.active);
    const audioElRef = useContext(audioElementContext)!;

    const [audioSrc, setAudioSrc] = useReducer(
        (oldSrc: string, newSrc: string) => {
            if (oldSrc.startsWith("blob:")) {
                URL.revokeObjectURL(oldSrc);
            }
            return newSrc;
        },
        "",
    );
    const fallbackAudioUrlRef = useRef("");
    const audioLoadRevision = useRef(0);

    useEffect(() => {
        function onKeydown(ev: KeyboardEvent) {
            if (blocksSynchronizerKeys(ev.target)) {
                return;
            }

            if (!playback.ready || ev.repeat) {
                return;
            }

            const action = getMatchedAction(ev, keyBindings);

            switch (action) {
                case InputAction.SeekBackward:
                    ev.preventDefault();
                    playback.step(ev, -5);
                    break;
                case InputAction.SeekForward:
                    ev.preventDefault();
                    playback.step(ev, 5);
                    break;
                case InputAction.ResetRate:
                    ev.preventDefault();
                    if (playback.rateEnabled) playback.playbackRate = 1;
                    break;
                case InputAction.IncreaseRate: {
                    ev.preventDefault();
                    const rate = playback.playbackRate;
                    if (playback.rateEnabled) playback.playbackRate = stepPlaybackRate(rate, 1);
                    break;
                }
                case InputAction.DecreaseRate: {
                    ev.preventDefault();
                    const rate = playback.playbackRate;
                    if (playback.rateEnabled) playback.playbackRate = stepPlaybackRate(rate, -1);
                    break;
                }
                case InputAction.TogglePlay:
                    ev.preventDefault();
                    playback.toggle();
                    break;
            }
        }
        document.addEventListener("keydown", onKeydown);

        return () => document.removeEventListener("keydown", onKeydown);
    }, [keyBindings, audio, externalActive, playback]);

    useEffect(() => {
        const onProjectAudio = (ev: Event) => {
            const revision = ++audioLoadRevision.current;
            const detail = (ev as CustomEvent<ProjectAudioLoadDetail>).detail;
            if (detail?.file) {
                fallbackAudioUrlRef.current = "";
                removeSessionText(SSK.audioSrc);
                receiveFile(detail.file, setAudioSrc, lang, () => revision === audioLoadRevision.current);
                return;
            }
            if (detail && "url" in detail && typeof detail.url === "string") {
                audio.current?.pause();
                fallbackAudioUrlRef.current = detail.fallbackUrl || "";
                if (detail.url) writeSessionText(SSK.audioSrc, detail.url);
                else removeSessionText(SSK.audioSrc);
                setAudioSrc(detail.url);
                if (!detail.url) {
                    currentTimePubSub.pub(0);
                    audioStatePubSub.pub({ type: AudioActionType.getDuration, payload: 0 });
                    audioStatePubSub.pub({ type: AudioActionType.pause, payload: true });
                }
            }
        };
        window.addEventListener(LOAD_PROJECT_AUDIO_EVENT, onProjectAudio as EventListener);
        return () => window.removeEventListener(LOAD_PROJECT_AUDIO_EVENT, onProjectAudio as EventListener);
    }, [lang]);

    useEffect(() => {
        const handler = () => {
            if (!document.hidden) {
                currentTimePubSub.pub(audio.currentTime);
                audioStatePubSub.pub({
                    type: AudioActionType.pause,
                    payload: audio.paused,
                });
            }
        };
        document.addEventListener("visibilitychange", handler);
        return () => document.removeEventListener("visibilitychange", handler);
    }, [audio]);

    const rafId = useRef(0);

    const onAudioLoadedMetadata = useCallback(() => {
        fallbackAudioUrlRef.current = "";
        cancelAnimationFrame(rafId.current);
        audioStatePubSub.pub({
            type: AudioActionType.getDuration,
            payload: audio.duration,
        });
    }, [audio]);

    const syncCurrentTime = useCallback(() => {
        currentTimePubSub.pub(audio.currentTime);
        rafId.current = requestAnimationFrame(syncCurrentTime);
    }, [audio]);

    const onAudioPlay = useCallback(() => {
        if (externalActive) {
            audio.current?.pause();
            return;
        }
        rafId.current = requestAnimationFrame(syncCurrentTime);
        audioStatePubSub.pub({
            type: AudioActionType.pause,
            payload: false,
        });
    }, [audio, externalActive, syncCurrentTime]);

    const onAudioPause = useCallback(() => {
        cancelAnimationFrame(rafId.current);
        audioStatePubSub.pub({
            type: AudioActionType.pause,
            payload: true,
        });
    }, []);

    const onAudioEnded = useCallback(() => {
        cancelAnimationFrame(rafId.current);
        audioStatePubSub.pub({
            type: AudioActionType.pause,
            payload: true,
        });
    }, []);

    const onAudioTimeUpdate = useCallback(() => {
        if (audio.paused) {
            currentTimePubSub.pub(audio.currentTime);
        }
    }, [audio]);

    const onAudioRateChange = useCallback(() => {
        audioStatePubSub.pub({
            type: AudioActionType.rateChange,
            payload: audio.playbackRate,
        });
    }, [audio]);

    const onAudioError = useCallback(
        (ev: React.SyntheticEvent<HTMLAudioElement>) => {
            const fallbackUrl = fallbackAudioUrlRef.current;
            const fallbackHref = fallbackUrl ? new URL(fallbackUrl, window.location.href).href : "";
            if (fallbackUrl && audio.current?.src !== fallbackHref) {
                fallbackAudioUrlRef.current = "";
                writeSessionText(SSK.audioSrc, fallbackUrl);
                setAudioSrc(fallbackUrl);
                return;
            }
            const el = ev.target as HTMLAudioElement;
            const error = el.error!;
            const message = lang.audio.error[error.code] || error.message || lang.audio.error[0];
            toastPubSub.pub({
                type: "warning",
                text: message,
            });
        },
        [lang, audio],
    );

    return (
        <footer className="app-footer">
            <audio
                ref={audioElRef}
                src={audioSrc || undefined}
                controls={!externalActive && prefState.builtInAudio}
                hidden={externalActive || !prefState.builtInAudio}
                preload="metadata"
                onLoadedMetadata={onAudioLoadedMetadata}
                onPlay={onAudioPlay}
                onPause={onAudioPause}
                onEnded={onAudioEnded}
                onTimeUpdate={onAudioTimeUpdate}
                onRateChange={onAudioRateChange}
                onError={onAudioError}
            />
            {(externalActive || !prefState.builtInAudio) && <AudioPlayer lang={lang} />}
        </footer>
    );
};

type TsetAudioSrc = (src: string) => void;

function audioImportErrorText(
    error: Error,
    lang: { ui: { unsupportedAudioFile: string; audioDecodeWorkerFailed: string } },
): string {
    if (error.message === AUDIO_UNSUPPORTED_ERROR) return lang.ui.unsupportedAudioFile;
    if (error.message === AUDIO_DECODE_WORKER_ERROR) return lang.ui.audioDecodeWorkerFailed;
    return error.message;
}

const receiveFile = (
    file: File,
    setAudioSrc: TsetAudioSrc,
    lang: { ui: { unsupportedAudioFile: string; audioDecodeWorkerFailed: string } },
    isCurrent: () => boolean,
): void => {
    void prepareAudioFile(file)
        .then(({ file: prepared }) => {
            if (isCurrent()) setAudioSrc(URL.createObjectURL(prepared));
        })
        .catch((error: Error) => {
            if (!isCurrent()) return;
            toastPubSub.pub({
                type: "warning",
                text: audioImportErrorText(error, lang),
            });
        });
};
