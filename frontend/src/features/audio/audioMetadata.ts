import type { MetadataSources, MetaModel } from "../../shared/api/types.js";

export function mergeAudioMetadata(
    current: MetaModel,
    sources: MetadataSources,
    incoming: MetaModel,
    audioOwnedOnly = false,
) {
    const metadata = { ...incoming };
    const nextSources = { ...sources };
    for (const key of ["track", "artist", "album"] as const) {
        if (sources[key] === "manual" || (audioOwnedOnly && sources[key] !== "audio")) metadata[key] = current[key];
        else nextSources[key] = "audio";
    }
    return { metadata, sources: nextSources };
}

export function externalMetadata(
    track: { title: string; artist: string; duration: number; album?: string; track: string[] },
): MetaModel {
    return {
        track: track.title,
        artist: track.artist,
        album: track.album ?? track.track[3] ?? "",
        duration: track.duration,
    };
}

export function automaticMetadataSources(sources: MetadataSources): MetadataSources {
    return Object.fromEntries(Object.entries(sources).map(([key, value]) => [key, value === "manual" ? null : value]));
}
