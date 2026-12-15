import { useContext, useEffect, useReducer } from "react";
import { convertTimeToTag } from "../../domain/lyrics/lyricsDocument.js";
import { appContext } from "../../shared/appContext.js";
import { audioStatePubSub } from "../../shared/audioPlaybackEvents.js";
import { PLAYBACK_LOG_LIMIT, playbackRateFromLog, playbackRateToLog } from "../../shared/playbackRate.js";
import { Forward5sSVG, PauseSVG, PlaySVG, Replay5sSVG } from "../../ui/icons.js";
import { DeferredSlider } from "./DeferredSlider.js";
import { usePlayback } from "./usePlayback.js";
import { Waveform } from "./Waveform.js";

export const AudioPlayer: React.FC<{ lang: Language }> = ({ lang }) => {
    const audio = usePlayback();
    const { prefState } = useContext(appContext);
    const [, refresh] = useReducer(n => n + 1, 0);
    const external = audio.external;
    useEffect(() => {
        const off = audio.subscribe(Symbol(), () => refresh());
        const state = audioStatePubSub.sub(Symbol(), () => refresh());
        return () => {
            off();
            state();
        };
    }, [audio, external]);
    const waveform = !external && prefState.showWaveform && Boolean(audio.src);
    const slider = (
        name: string,
        min: number,
        max: number,
        value: number,
        disabled: boolean,
        change: (v: number) => Promise<boolean> | void,
    ) => external
        ? (
            <DeferredSlider
                key={`${audio.sourceKey}:${name}`}
                name={name}
                min={min}
                max={max}
                value={value}
                disabled={disabled}
                sourceKey={audio.sourceKey}
                currentSource={() => audio.sourceKey}
                canCommit={() => name === "timeline" ? audio.ready : audio.rateEnabled}
                commit={change}
            />
        )
        : (
            <div className={`slider ${name}-slider`}>
                <progress value={(value - min) / (max - min || 1)} />
                <input
                    type="range"
                    className={name}
                    aria-label={name}
                    min={min}
                    max={max}
                    step="any"
                    value={value}
                    disabled={disabled}
                    onInput={event => change(Number(event.currentTarget.value))}
                />
            </div>
        );
    return (
        <section className={`lrc-audio${audio.paused ? "" : " playing"}`}>
            <button
                className="ripple glow"
                title={lang.audio.replay5s}
                disabled={!audio.ready}
                onClick={ev => audio.step(ev, -5)}
            >
                <Replay5sSVG />
            </button>
            <button
                className="ripple glow"
                title={audio.paused ? lang.audio.play : lang.audio.pause}
                disabled={!audio.ready}
                onClick={() => audio.toggle()}
            >
                {audio.paused ? <PlaySVG /> : <PauseSVG />}
            </button>
            <button
                className="ripple glow"
                title={lang.audio.forward5s}
                disabled={!audio.ready}
                onClick={ev => audio.step(ev, 5)}
            >
                <Forward5sSVG />
            </button>
            <time
                style={{
                    minWidth: `${
                        Math.max(5, convertTimeToTag(audio.duration, waveform ? prefState.fixed : 0, false).length) * 2
                        + 3
                    }ch`,
                }}
            >
                {convertTimeToTag(audio.displayTime, waveform ? prefState.fixed : 0, false)} /{" "}
                {convertTimeToTag(audio.duration, waveform ? prefState.fixed : 0, false)}
            </time>
            {waveform
                ? (
                    <div className="slider waveform-container">
                        <Waveform
                            value={audio.currentTime}
                            onSeek={time => {
                                audio.currentTime = time;
                            }}
                        />
                    </div>
                )
                : slider("timeline", 0, audio.duration, audio.displayTime, !audio.ready, value => audio.seek(value))}
            <button
                className="ripple glow"
                title={lang.audio.resetRate}
                disabled={!audio.rateEnabled}
                onClick={() => {
                    audio.playbackRate = 1;
                }}
            >
                X {audio.playbackRate.toFixed(2)}
            </button>
            {slider(
                "playbackrate",
                -PLAYBACK_LOG_LIMIT,
                PLAYBACK_LOG_LIMIT,
                playbackRateToLog(audio.playbackRate),
                !audio.rateEnabled,
                value => {
                    audio.playbackRate = playbackRateFromLog(value);
                },
            )}
        </section>
    );
};
