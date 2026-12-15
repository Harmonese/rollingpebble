import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useContext as useAppContext } from "react";
import { convertTimeToTag } from "../../domain/lyrics/lyricsDocument.js";
import { useAudio } from "../../hooks/useAudio.js";
import { appContext } from "../../shared/appContext.js";
import { Button } from "../../ui/Button.js";
import { Input } from "../../ui/index.js";
import { MessageText } from "../../ui/Message.js";
import { createPubSub } from "../../utils/pubsub.js";
import {
    acceptExternalSample,
    calibratedTrack,
    EXTERNAL_FRESH_MS,
    externalPosition,
    type ExternalSample,
    type ExternalTrack,
    trackKey,
} from "./externalClock.js";

type Native = { invoke: (command: string, args: Record<string, unknown>) => Promise<unknown> };
type Anchor = { track: ExternalTrack; at: number };
const eventName = "rollingpebble:external-player";
const getNative = () => (window as unknown as { __TAURI_INTERNALS__?: Native }).__TAURI_INTERNALS__;
const invoke = <Result,>(action: string, generation: number) =>
    getNative()!.invoke("external_player", { action, generation }) as Promise<Result>;
let nextGeneration = 0;

export const externalTime = createPubSub<number | undefined>();

function useController() {
    const audio = useAudio();
    const { lang } = useAppContext(appContext);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [rateUnsupported, setRateUnsupported] = useState(false);
    const controlling = useRef(false);
    const seekBarrier = useRef<{ key: string; target: number; at: number; until: number }>();
    const lastRate = useRef(1);
    const [available, setAvailable] = useState(false);
    const [active, setActive] = useState(false);
    const [bound, setBound] = useState<ExternalTrack>();
    const [ready, setReady] = useState(false);
    const [offset, setOffsetState] = useState(0);
    const [syncRate, setSyncRateState] = useState<number | null>(null);
    const syncClock = useRef<{ rate: number; since: number } | null>(null);
    const session = useRef<{ generation: number; stop: () => void; refresh: () => Promise<void> }>();
    const locked = useRef<ExternalTrack>();
    const latest = useRef<Anchor>();
    const anchor = useRef<Anchor>();
    const offsetRef = useRef(0);

    const setOffset = (value: number) => {
        offsetRef.current = Math.max(-2000, Math.min(2000, Math.round(value)));
        setOffsetState(offsetRef.current);
    };
    const read = useCallback((calibrated = false) => {
        const value = anchor.current;
        return value && externalPosition(value.track, value.at, performance.now(), calibrated ? offsetRef.current : 0);
    }, []);
    const setSyncRate = (value: number | null) => {
        if (value !== null && (!Number.isFinite(value) || value < 0.5 || value > 2)) return;
        const previous = anchor.current;
        const position = read();
        syncClock.current = value === null ? null : { rate: value, since: Date.now() };
        setSyncRateState(value);
        if (previous && position !== undefined && value !== null) {
            const track = { ...previous.track, position, rate: previous.track.playing ? value : 0 };
            anchor.current = { track, at: performance.now() };
            setBound(track);
            lastRate.current = value;
        }
    };
    const control = async (action: "play" | "pause" | "seek" | "rate", value?: number) => {
        const current = session.current;
        const track = locked.current;
        if (!current || !track || read() === undefined || controlling.current) return false;
        if (action === "rate" && track.player === "com.netease.163music") return false;
        controlling.current = true;
        setBusy(true);
        setError("");
        let confirmed = false;
        if (action === "seek") {
            const now = performance.now();
            seekBarrier.current = { key: trackKey(track), target: value!, at: now, until: now + 4000 };
        }
        try {
            await getNative()!.invoke("external_player", {
                action,
                generation: current.generation,
                value,
                expected: [track.player, track.track],
            });
            const started = performance.now();
            await current.refresh();
            while (performance.now() - started < 3000) {
                await new Promise(resolve => setTimeout(resolve, 100));
                if (session.current !== current || !locked.current || trackKey(locked.current) !== trackKey(track)) {
                    return false;
                }
                const sample = anchor.current;
                if (!sample || sample.at < started) continue;
                const actual = sample.track;
                if (
                    action === "rate"
                        ? Math.abs(actual.rate - value!) < .01
                        : action === "seek"
                        ? Math.abs(
                            actual.position
                                - (value!
                                    + (actual.playing ? Math.max(0, sample.at - started) / 1000 * actual.rate : 0)),
                        ) < 2
                        : actual.playing === (action === "play")
                ) {
                    confirmed = true;
                    if (action === "seek" && seekBarrier.current) {
                        seekBarrier.current.until = performance.now() + EXTERNAL_FRESH_MS;
                    }
                    return true;
                }
            }
            if (action === "rate" && read() !== undefined) {
                setRateUnsupported(true);
                setError(lang.externalPlayer.rateUnsupported);
            } else setError(lang.externalPlayer.controlFailed);
            return false;
        } catch {
            if (session.current === current) setError(lang.externalPlayer.controlFailed);
            return false;
        } finally {
            if (action === "seek" && !confirmed) seekBarrier.current = undefined;
            controlling.current = false;
            setBusy(false);
        }
    };
    const returnLocal = async () => {
        if (busy) return false;
        if (session.current && read() !== undefined && !(await control("pause"))) return false;
        disconnect();
        return true;
    };
    const disconnect = useCallback(() => {
        const previous = session.current;
        session.current = undefined;
        previous?.stop();
        seekBarrier.current = undefined;
        locked.current = undefined;
        latest.current = undefined;
        anchor.current = undefined;
        syncClock.current = null;
        setSyncRateState(null);
        setActive(false);
        setBound(undefined);
        setReady(false);
        setOffset(0);
        setRateUnsupported(false);
        setError("");
        externalTime.pub(undefined);
    }, []);

    useEffect(() => {
        let current = true;
        if (getNative() && /Macintosh|Mac OS X/.test(navigator.userAgent)) {
            void invoke<boolean>("available", 0).then(value => {
                if (current) setAvailable(value);
            }).catch(() => {});
        }
        return () => {
            current = false;
            disconnect();
        };
    }, [disconnect]);

    const follow = (value: Anchor) => {
        locked.current = value.track;
        anchor.current = value;
        setBound(value.track);
        lastRate.current = value.track.rate || 1;
        setRateUnsupported(false);
    };
    const connect = () => {
        if (!available || session.current) return;
        audio.current?.pause();
        const generation = ++nextGeneration;
        let sequence = -1;
        let frame = 0;
        let polling = false;
        let previousReady = false;
        let previousPosition: number | undefined;
        const receive = (message: ExternalSample) => {
            const now = Date.now();
            if (
                session.current?.generation !== generation || !acceptExternalSample(message, generation, sequence, now)
            ) {
                return;
            }
            sequence = message.sequence;
            const delay = Math.max(0, now - message.sampledAt);
            let track = message.snapshot;
            if (track && syncClock.current) {
                if (track.player === "com.netease.163music") {
                    if (
                        anchor.current && trackKey(anchor.current.track) === trackKey(track)
                        && performance.now() - delay < anchor.current.at
                    ) return;
                    track = calibratedTrack(
                        track,
                        syncClock.current.rate,
                        anchor.current,
                        performance.now() - delay,
                        syncClock.current.since,
                        message.sampledAt,
                    );
                } else {
                    syncClock.current = null;
                    setSyncRateState(null);
                }
            }
            latest.current = track ? { track, at: performance.now() - delay } : undefined;
            const value = latest.current;
            if (!value) {
                anchor.current = undefined;
                return;
            }
            if (!locked.current) follow(value);
            else if (trackKey(value.track) === trackKey(locked.current)) {
                const barrier = seekBarrier.current;
                if (barrier && barrier.key === trackKey(value.track) && performance.now() < barrier.until) {
                    const expected = barrier.target
                        + (value.track.playing
                            ? Math.max(0, performance.now() - barrier.at) / 1000 * value.track.rate
                            : 0);
                    if (Math.abs(value.track.position - expected) > 2) return;
                }
                anchor.current = value;
                if (value.track.rate > 0) lastRate.current = value.track.rate;
                setBound(value.track);
            } else {
                // Follow the system's active player/track without sending playback commands.
                seekBarrier.current = undefined;
                setOffset(0);
                follow(value);
            }
        };
        const onSample = (event: Event) => receive((event as CustomEvent<ExternalSample>).detail);
        const poll = async () => {
            if (polling || session.current?.generation !== generation) return;
            polling = true;
            try {
                receive(await invoke<ExternalSample>("sample", generation));
            } catch {
            } finally {
                polling = false;
            }
        };
        const tick = () => {
            const position = read();
            if ((position !== undefined) !== previousReady) {
                previousReady = position !== undefined;
                setReady(previousReady);
            }
            if (position !== previousPosition) {
                previousPosition = position;
                externalTime.pub(position);
            }
            frame = requestAnimationFrame(tick);
        };
        window.addEventListener(eventName, onSample);
        const interval = window.setInterval(() => void poll(), 1000);
        session.current = {
            generation,
            refresh: poll,
            stop: () => {
                window.removeEventListener(eventName, onSample);
                clearInterval(interval);
                cancelAnimationFrame(frame);
                void invoke("stop", generation).catch(() => {});
            },
        };
        setActive(true);
        frame = requestAnimationFrame(tick);
        void invoke("start", generation).catch(() => {}).finally(() => {
            if (session.current?.generation !== generation) void invoke("stop", generation).catch(() => {});
        });
        void poll();
    };
    return {
        available,
        active,
        bound,
        ready,
        offset,
        setOffset,
        syncRate,
        setSyncRate,
        connect,
        disconnect,
        read,
        control,
        returnLocal,
        busy,
        error,
        rateUnsupported,
        rate: bound?.rate || lastRate.current,
    };
}

const ExternalContext = createContext<ReturnType<typeof useController> | null>(null);
export const useExternalPlayer = () => useContext(ExternalContext);

export function ExternalPlayerProvider({ children }: { children: ReactNode }) {
    const controller = useController();
    return <ExternalContext.Provider value={controller}>{children}</ExternalContext.Provider>;
}

export function ExternalPosition({ fixed }: { fixed: Fixed }) {
    const external = useExternalPlayer();
    const [time, setTime] = useState(() => external?.read());
    useEffect(() => externalTime.sub(Symbol(), setTime), []);
    return <time className="playback-cursor">{time === undefined ? "—" : convertTimeToTag(time, fixed)}</time>;
}

export function ExternalPlayerControls({ lang, disabled = false }: { lang: Language; disabled?: boolean }) {
    const player = useExternalPlayer();
    if (!player?.available) return null;
    const labels = lang.externalPlayer;
    if (!player.active) {
        return (
            <>
                <Button disabled={disabled || player.busy} onClick={player.connect}>{labels.connect}</Button>
                {player.error && <MessageText type="error">{player.error}</MessageText>}
            </>
        );
    }
    const track = player.bound;
    return (
        <div className="external-player-controls">
            <Button disabled={disabled || player.busy} onClick={() => void player.returnLocal()}>
                {labels.disconnect}
            </Button>
            <span title={track?.title}>
                {track
                    && `${track.player === "com.netease.163music" ? labels.netease : track.player} · ${track.title} · `}
                {player.ready ? (track?.playing ? labels.playing : labels.paused) : labels.waiting}
            </span>

            <label>
                {labels.offset}
                <OffsetInput key={track && trackKey(track)} value={player.offset} onChange={player.setOffset} />
            </label>
            {track?.player === "com.netease.163music" && (
                <label title={labels.syncRateHint}>
                    {labels.syncRate}
                    <SynchronizationRate
                        value={player.syncRate}
                        onChange={player.setSyncRate}
                        disabled={disabled || player.busy}
                        placeholder={labels.systemRate}
                    />
                </label>
            )}
            {player.error && <MessageText type="error">{player.error}</MessageText>}
        </div>
    );
}

function SynchronizationRate({ value, onChange, disabled, placeholder }: {
    value: number | null;
    onChange: (value: number | null) => void;
    disabled: boolean;
    placeholder: string;
}) {
    const [draft, setDraft] = useState(value === null ? "" : String(value));
    return (
        <Input
            type="number"
            min={0.5}
            max={2}
            step={0.01}
            value={draft}
            disabled={disabled}
            placeholder={placeholder}
            onChange={event => {
                const text = event.target.value;
                setDraft(text);
                if (!text) onChange(null);
                else if (Number(text) >= 0.5 && Number(text) <= 2) onChange(Number(text));
            }}
            onBlur={() => setDraft(value === null ? "" : String(value))}
        />
    );
}

function OffsetInput({ value, onChange }: { value: number; onChange: (value: number) => void }) {
    const [draft, setDraft] = useState(String(value));
    return (
        <input
            value={draft}
            onChange={event => {
                const text = event.target.value;
                if (!/^[+-]?\d*$/.test(text)) return;
                setDraft(text);
                if (/\d/.test(text)) onChange(Number(text));
                else if (!text) onChange(0);
            }}
            onBlur={() => setDraft(String(value))}
        />
    );
}
