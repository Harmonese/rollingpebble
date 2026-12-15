type TimestampTransform = (milliseconds: number) => number;

function fractionalDigits(milliseconds: number): number {
    if (milliseconds % 10 !== 0) return 3;
    if (milliseconds % 100 !== 0) return 2;
    if (milliseconds % 1_000 !== 0) return 1;
    return 0;
}

function transformTimestamps(text: string, transform: TimestampTransform): { text: string; count: number } {
    let count = 0;
    const result = text.replace(
        /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g,
        (_match, min: string, sec: string, fraction = "") => {
            count++;
            const milliseconds = parseInt(min) * 60_000 + parseInt(sec) * 1_000
                + parseInt(fraction.padEnd(3, "0") || "0");
            const transformed = Math.max(0, Math.round(transform(milliseconds)));
            const minutes = Math.floor(transformed / 60_000);
            const seconds = Math.floor((transformed % 60_000) / 1_000);
            const remainder = transformed % 1_000;
            const digits = Math.max(2, fraction.length, fractionalDigits(remainder));
            const suffix = digits ? `.${String(remainder).padStart(3, "0").slice(0, digits)}` : "";
            return `[${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}${suffix}]`;
        },
    );
    return { text: result, count };
}

export function shiftTimestamps(text: string, offsetMs: number): { text: string; count: number } {
    if (!offsetMs) return { text, count: 0 };
    return transformTimestamps(text, milliseconds => milliseconds + offsetMs);
}

export function linearTransform(text: string, scale: number, offsetMs: number): { text: string; count: number } {
    return transformTimestamps(text, milliseconds => scale * milliseconds + offsetMs);
}
