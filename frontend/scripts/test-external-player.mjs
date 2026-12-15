import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/features/audio/externalClock.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { acceptExternalSample, externalPosition, trackKey, calibratedTrack } = await import(
    `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);
const track = {
    player: "com.netease.163music",
    track: ["1", "Song"],
    title: "Song",
    artist: "",
    duration: 180,
    position: 20,
    playing: true,
    rate: 1.5,
};
assert.equal(externalPosition(track, 1000, 2000), 21.5);
assert.equal(externalPosition(track, 1000, 2000, 500), 22);
assert.equal(externalPosition(track, 1000, 2000, -500), 21);
assert.equal(externalPosition({ ...track, position: 0.1 }, 1000, 1000, -200), 0);
assert.equal(externalPosition({ ...track, position: 179.9 }, 1000, 1000, 200), 180);
assert.equal(externalPosition({ ...track, position: 140, playing: false }, 2000, 2500), 140);
assert.equal(externalPosition({ ...track, position: 15 }, 2400, 2500), 15.15);
assert.equal(externalPosition(track, 1000, 4000), undefined);
assert.equal(trackKey({ ...track, position: 140 }), trackKey(track));
assert.notEqual(trackKey({ ...track, track: ["2", "New song"] }), trackKey(track));
assert.notEqual(trackKey({ ...track, player: "browser" }), trackKey(track));
const sample = { generation: 2, sequence: 9, sampledAt: 1000, snapshot: track };
assert.equal(acceptExternalSample(sample, 2, 8, 1100), true);
assert.equal(acceptExternalSample(sample, 3, 8, 1100), false);
assert.equal(acceptExternalSample(sample, 2, 9, 1100), false);
assert.equal(acceptExternalSample(sample, 2, 8, 4000), false);

const raw = { ...track, rate: 1, sourcePosition: 20, sourceTimestamp: 1000 };
const initial = { track: { ...raw, position: 25, rate: 1.5 }, at: 6000 };
let calibrated = calibratedTrack(raw, 1.5, initial, 7000, 6000, 7000);
assert.equal(calibrated.position, 26.5, "An old system anchor must not undo manual clock calibration");
assert.equal(calibrated.rate, 1.5);
calibrated = calibratedTrack(
    { ...raw, sourcePosition: 40, sourceTimestamp: 7500 },
    1.5,
    { track: calibrated, at: 7000 },
    8000,
    6000,
    8000,
);
assert.equal(calibrated.position, 40.75, "Fresh native anchors must correct seeks with the calibrated rate");
const paused = calibratedTrack(
    { ...raw, playing: false, position: 40.75, sourceTimestamp: 8000, sourcePosition: 40.75 },
    1.5,
    { track: calibrated, at: 8000 },
    9000,
    6000,
    9000,
);
assert.equal(paused.position, 40.75);
assert.equal(paused.rate, 0);
const another = calibratedTrack({ ...raw, track: ["other"], position: 2 }, 0.75, initial, 7000, 6000, 7000);
assert.equal(another.position, 2, "Track changes must not inherit the previous playhead");
assert.equal(another.rate, 0.75);
console.log(
    "External clock: reported fractional speeds, manual calibration, stale anchors, seeks, pause and track isolation passed.",
);
