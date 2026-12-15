export type ExternalTrack = {
    player: string;
    title: string;
    artist: string;
    album?: string;
    track: string[];
    duration: number;
    position: number;
    playing: boolean;
    rate: number;
    sourcePosition?: number;
    sourceTimestamp?: number;
};

export type ExternalSample = {
    generation: number;
    sequence: number;
    sampledAt: number;
    snapshot: ExternalTrack | null;
};

export const EXTERNAL_FRESH_MS = 3000;
export const trackKey = (track: ExternalTrack) => JSON.stringify([track.player, track.track]);
export const clampPosition = (position: number, duration: number) => Math.min(duration, Math.max(0, position));

/** Manual calibration never sends transport commands or derives speed from interpolated positions. */
export function calibratedTrack(
    track: ExternalTrack,
    rate: number,
    previous: { track: ExternalTrack; at: number } | undefined,
    now: number,
    enabledAt: number,
    wallNow: number,
) {
    let position = track.position;
    if (
        track.sourceTimestamp !== undefined && track.sourcePosition !== undefined
        && track.sourceTimestamp >= enabledAt
    ) {
        position = track.sourcePosition
            + (track.playing ? Math.max(0, wallNow - track.sourceTimestamp) / 1000 * rate : 0);
    } else if (
        previous && trackKey(previous.track) === trackKey(track)
        && previous.track.playing === track.playing
    ) {
        position = previous.track.position + (track.playing ? Math.max(0, now - previous.at) / 1000 * rate : 0);
    }
    return { ...track, position: clampPosition(position, track.duration), rate: track.playing ? rate : 0 };
}

export function acceptExternalSample(message: ExternalSample, generation: number, sequence: number, now: number) {
    return message.generation === generation && message.sequence > sequence
        && now - message.sampledAt < EXTERNAL_FRESH_MS;
}

export function externalPosition(
    track: ExternalTrack,
    anchoredAt: number,
    now: number,
    offsetMs = 0,
): number | undefined {
    const age = Math.max(0, now - anchoredAt);
    if (age >= EXTERNAL_FRESH_MS) return undefined;
    const position = track.position + (track.playing ? age / 1000 * track.rate : 0);
    if (position > track.duration + 1) return undefined;
    return clampPosition(position + offsetMs / 1000, track.duration);
}
