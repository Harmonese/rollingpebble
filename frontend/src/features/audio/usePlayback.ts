import { useMemo, useRef } from "react";
import { useAudio } from "../../hooks/useAudio.js";
import { currentTimePubSub } from "../../shared/audioPlaybackEvents.js";
import { clampPlaybackRate } from "../../shared/playbackRate.js";
import { externalTime, useExternalPlayer } from "./ExternalPlayer.js";

export function usePlayback() {
    const local = useAudio();
    const external = useExternalPlayer();
    const current = useRef(external);
    current.current = external;
    return useMemo(() => ({
        get external() {
            return Boolean(current.current?.active);
        },
        get src() {
            return current.current?.active ? "" : local.src;
        },
        get sourceKey() {
            const player = current.current;
            return player?.active ? JSON.stringify(["external", player.bound?.player, player.bound?.track]) : local.src;
        },
        get duration() {
            return current.current?.active ? current.current.bound?.duration || 0 : local.duration;
        },
        get paused() {
            return current.current?.active ? !current.current.bound?.playing : local.paused;
        },
        get ready() {
            return current.current?.active ? current.current.ready && !current.current.busy : Boolean(local.duration);
        },
        get playbackRate() {
            return current.current?.active ? current.current.rate : local.playbackRate;
        },
        get rateEnabled() {
            return current.current?.active
                ? current.current.bound?.player !== "com.netease.163music"
                    && current.current.ready && !current.current.busy && !current.current.rateUnsupported
                    && Boolean(current.current.bound?.playing)
                : Boolean(local.duration);
        },
        set playbackRate(value: number) {
            if (current.current?.active) {
                if (
                    current.current.bound?.player !== "com.netease.163music" && current.current.ready
                    && !current.current.busy && !current.current.rateUnsupported && current.current.bound?.playing
                ) {
                    void current.current.control("rate", clampPlaybackRate(value));
                }
            } else local.playbackRate = value;
        },
        get displayTime() {
            const player = current.current;
            return player?.active ? player.read() ?? player.bound?.position ?? 0 : local.currentTime;
        },
        get currentTime() {
            return current.current?.active ? current.current.read() ?? 0 : local.currentTime;
        },
        seek(value: number): Promise<boolean> {
            if (current.current?.active) {
                if (!current.current.ready || current.current.busy) return Promise.resolve(false);
                return current.current.control(
                    "seek",
                    Math.min(current.current.bound?.duration || 0, Math.max(0, value)),
                );
            }
            local.currentTime = value;
            return Promise.resolve(true);
        },
        set currentTime(value: number) {
            if (current.current?.active) {
                void current.current.control(
                    "seek",
                    Math.min(current.current.bound?.duration || 0, Math.max(0, value)),
                );
            } else local.currentTime = value;
        },
        stamp() {
            return current.current?.active
                ? current.current.busy ? undefined : current.current.read(true)
                : local.duration
                ? local.currentTime
                : undefined;
        },
        step(ev: { altKey: boolean; shiftKey: boolean }, value: number, target?: number) {
            if (current.current?.active) {
                const time = current.current.read();
                if (time === undefined) return target ?? 0;
                const result = Math.min(
                    current.current.bound?.duration || 0,
                    Math.max(0, (target ?? time) + value * (ev.altKey ? .2 : 1) * (ev.shiftKey ? .5 : 1)),
                );
                void current.current.control("seek", result);
                return result;
            }
            return local.step(ev as MouseEvent, value, target);
        },
        toggle() {
            if (current.current?.active) {
                void current.current.control(current.current.bound?.playing ? "pause" : "play");
            } else local.toggle();
        },
        subscribe(key: symbol, callback: (time: number | undefined) => void) {
            return (current.current?.active ? externalTime : currentTimePubSub).sub(key, callback);
        },
    }), [local]);
}
