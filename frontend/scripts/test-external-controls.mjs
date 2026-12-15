import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
const source = await readFile(new URL("../src/features/audio/ExternalPlayer.tsx", import.meta.url), "utf8");
const clockHelpers = {};
new Function(
    "exports",
    ts.transpileModule(await readFile(new URL("../src/features/audio/externalClock.ts", import.meta.url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText,
)(clockHelpers);
const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const slots = [];
let cursor = 0;
const listeners = new Map();
const calls = [];
let sequence = 0,
    state = {
        player: "netease",
        title: "Song",
        artist: "Artist",
        track: ["1", "Song", "Artist", "Album"],
        duration: 100,
        position: 20,
        playing: true,
        rate: 1,
    };
let ignoreRate = false;
const react = {
    useState(initial) {
        const i = cursor++;
        if (!(i in slots)) slots[i] = initial;
        return [slots[i], value => slots[i] = typeof value === "function" ? value(slots[i]) : value];
    },
    useRef(initial) {
        const i = cursor++;
        return slots[i] ??= { current: initial };
    },
    useCallback(fn) {
        return fn;
    },
    useEffect(fn, deps) {
        const i = cursor++;
        if (!slots[i] || deps.length === 0) {
            if (!slots[i]) {
                slots[i] = true;
                fn();
            }
        }
    },
    createContext: () => ({}),
    useContext: () => ({ lang: { externalPlayer: { controlFailed: "failed", rateUnsupported: "unsupported" } } }),
};
const sample = generation => ({ generation, sequence: ++sequence, sampledAt: Date.now(), snapshot: { ...state } });
globalThis.window = {
    __TAURI_INTERNALS__: {
        async invoke(_, args) {
            calls.push(args);
            if (args.action === "available") return true;
            if (args.action === "sample") return sample(args.generation);
            if (args.action === "play") state = { ...state, playing: true, rate: 1 };
            if (args.action === "pause") state = { ...state, playing: false, rate: 0 };
            if (args.action === "seek") state = { ...state, position: args.value };
            if (args.action === "rate" && !ignoreRate) state = { ...state, rate: args.value };
        },
    },
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name),
    setInterval: fn => setInterval(fn, 20),
};
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Macintosh" }, configurable: true });
globalThis.requestAnimationFrame = fn => setTimeout(fn, 10);
globalThis.cancelAnimationFrame = clearTimeout;
const exports = {};
new Function("require", "exports", code + "\nexports.controller = useController;")(name => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return {};
    if (name.includes("useAudio")) {
        return {
            useAudio: () => ({
                current: {
                    pause() {
                        calls.push({ action: "local-pause" });
                    },
                },
            }),
        };
    }
    if (name.includes("externalClock")) {
        return {
            calibratedTrack: clockHelpers.calibratedTrack,
            EXTERNAL_FRESH_MS: 3000,
            trackKey: t => JSON.stringify([t.player, t.track]),
            acceptExternalSample: (m, g, s) => m.generation === g && m.sequence > s,
            externalPosition: t => t.position,
        };
    }
    if (name.includes("pubsub")) return { createPubSub: () => ({ pub() {} }) };
    return {};
}, exports);
const render = () => {
    cursor = 0;
    return exports.controller();
};
const delay = () => new Promise(resolve => setTimeout(resolve, 50));
let controller = render();
await delay();
controller = render();
assert.equal(controller.available, true);
controller.connect();
await delay();
controller = render();
assert.equal(controller.active, true);
assert.equal(controller.bound.title, "Song");
assert.equal(
    calls.some(call => call.action === "pause"),
    false,
    "Initial Connect must not pause the external player either",
);
assert.equal(await controller.control("play"), true);
controller = render();
assert.equal(controller.bound.playing, true);
assert.equal(await controller.control("seek", 42), true);
state = { ...state, position: 5 };
await new Promise(resolve => setTimeout(resolve, 1100));
controller = render();
assert.equal(controller.read(), 42, "A late pre-seek sample must not pull playback back after confirmation");
state = { ...state, position: 42 };
assert.equal(await controller.control("rate", 1.5), true);
ignoreRate = true;
assert.equal(await controller.control("rate", 2), false);
controller = render();
assert.equal(controller.rateUnsupported, true);
assert.equal(controller.error, "unsupported");
assert.equal(await controller.returnLocal(), true);
controller = render();
assert.equal(controller.active, false);
assert.ok(calls.some(call => call.action === "local-pause"));
assert.ok(
    calls.filter(call => ["play", "pause", "seek", "rate"].includes(call.action)).every(call =>
        call.generation > 0 && call.expected[0] === "netease"
    ),
);
state = { ...state, player: "com.netease.163music" };
controller.connect();
await delay();
controller = render();
const count = calls.filter(call => call.action === "rate").length;
assert.equal(await controller.control("rate", 2), false);
assert.equal(
    calls.filter(call => call.action === "rate").length,
    count,
    "NetEase rate requests must be rejected before native invocation",
);
controller.setSyncRate(1.5);
controller = render();
assert.equal(controller.rate, 1.5);
assert.equal(controller.syncRate, 1.5);
await delay();
controller = render();
assert.equal(controller.rate, 1.5, "System samples reporting 1x must not reset manual calibration");
assert.equal(
    calls.filter(call => call.action === "rate").length,
    count,
    "Clock calibration must not send speed commands",
);
const pausesBeforeSongChange = calls.filter(call => call.action === "pause").length;
state = {
    ...state,
    title: "Second song",
    artist: "Second artist",
    album: "Second album",
    track: ["second", "Second song", "Second artist", "Second album"],
    playing: true,
    rate: 1,
};
await delay();
controller = render();
assert.equal(controller.bound.title, "Second song");
assert.equal(controller.bound.artist, "Second artist");
assert.equal(controller.bound.album, "Second album");
assert.equal(controller.bound.playing, true);
assert.equal(controller.candidate, undefined, "Same-player song changes must not wait for confirmation");
assert.equal(
    calls.filter(call => call.action === "pause").length,
    pausesBeforeSongChange,
    "Following a new song must not pause it",
);
state = { ...state, player: "another-player", title: "Other song", track: ["other", "Other song"] };
await delay();
controller = render();
assert.equal(controller.bound.title, "Other song");
assert.equal(controller.bound.player, "another-player");
assert.equal(controller.bound.playing, true);
assert.equal(
    calls.filter(call => call.action === "pause").length,
    pausesBeforeSongChange,
    "Cross-player follow must not issue pause",
);
assert.equal(controller.candidate, undefined);
assert.equal(controller.syncRate, null, "Following another player clears NetEase calibration");

await controller.returnLocal();
assert.equal(listeners.size, 0);
console.log(
    "External controls: simulated connection, confirmed transport/seek/rate, unsupported-rate feedback, pause-before-disconnect and bound command identity passed.",
);
