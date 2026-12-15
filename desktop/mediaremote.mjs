import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const version = "0.7.7";
const sha256 = "2d9c10177dfff499fe396fe0137b9d1c501c8a3f4799cb747c0016f8b55db5b0";

export function extendMediaRemoteLauncher(script) {
    const replacements = [
        ['  speed    Sets the playback speed', '  rate     Sets a fractional playback rate (Rolling Pebble extension)\n  speed    Sets the playback speed'],
        ['  speed(speed)\n', '  rate(speed)\n    speed: A fractional playback multiplier\n  speed(speed)\n'],
        ['  || $function_name eq "speed"\n', '  || $function_name eq "speed"\n  || $function_name eq "rate"\n'],
        ['elsif ($function_name eq "speed") {', 'elsif ($function_name eq "speed" || $function_name eq "rate") {'],
    ];
    for (const [before, after] of replacements) {
        if (!script.includes(before) || script.indexOf(before) !== script.lastIndexOf(before)) {
            throw new Error("MediaRemote launcher extension does not match the pinned source");
        }
        script = script.replace(before, after);
    }
    return script;
}

export function prepareMediaRemote() {
    const work = mkdtempSync(join(tmpdir(), "rollingpebble-mediaremote-"));
    const destination = resolve("desktop/bin/mediaremote");
    try {
        const archive = join(work, "source.tar.gz");
        execFileSync("/usr/bin/curl", [
            "-fsSL", "--retry", "2", "--max-time", "60", "-o", archive,
            `https://codeload.github.com/ungive/mediaremote-adapter/tar.gz/refs/tags/v${version}`,
        ]);
        if (createHash("sha256").update(readFileSync(archive)).digest("hex") !== sha256) {
            throw new Error("MediaRemote Adapter source hash does not match");
        }
        execFileSync("/usr/bin/tar", ["-xf", archive, "-C", work]);
        const source = join(work, `mediaremote-adapter-${version}`);
        const build = join(work, "build");
        copyFileSync(new URL("./mediaremote/fractional_rate.m", import.meta.url), join(source, "src/adapter/fractional_rate.m"));
        appendFileSync(join(source, "CMakeLists.txt"), "\ntarget_sources(MediaRemoteAdapter PRIVATE src/adapter/fractional_rate.m)\n");
        execFileSync("cmake", [
            "-S", source, "-B", build, "-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0", "-DCMAKE_BUILD_TYPE=Release",
        ], { stdio: "inherit" });
        execFileSync("cmake", ["--build", build, "--target", "MediaRemoteAdapter"], { stdio: "inherit" });
        rmSync(destination, { recursive: true, force: true });
        mkdirSync(join(destination, "resources"), { recursive: true });
        execFileSync("/usr/bin/ditto", [
            join(build, "MediaRemoteAdapter.framework"), join(destination, "MediaRemoteAdapter.framework"),
        ]);
        writeFileSync(join(destination, "resources/mediaremote-adapter.pl"),
            extendMediaRemoteLauncher(readFileSync(join(source, "bin/mediaremote-adapter.pl"), "utf8")));
        copyFileSync(join(source, "LICENSE"), join(destination, "resources/LICENSE"));
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) prepareMediaRemote();
