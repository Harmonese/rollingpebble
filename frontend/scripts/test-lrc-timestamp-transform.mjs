import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../src/features/lrc-utils/timestampTransform.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const utils = {};
new Function("exports", code)(utils);

const sample =
    `[01:00.378] I'm your sex slave\n[01:01.432] Strip me down\n[01:07.610] I'm your sex slave\n[01:28.199] Baby make me\n[03:04.218] I'm your sex slave`;
assert.deepEqual(utils.shiftTimestamps(sample, 1), {
    text:
        `[01:00.379] I'm your sex slave\n[01:01.433] Strip me down\n[01:07.611] I'm your sex slave\n[01:28.200] Baby make me\n[03:04.219] I'm your sex slave`,
    count: 5,
});
assert.equal(utils.shiftTimestamps("[00:01.23]A\n[00:02.3]B", 10).text, "[00:01.24]A\n[00:02.31]B");
assert.equal(utils.shiftTimestamps("[00:01.23]A", 1).text, "[00:01.231]A");
assert.equal(utils.shiftTimestamps("[00:00.001]A", -10).text, "[00:00.000]A");
assert.equal(utils.linearTransform("[00:01.378]A", 1, 1).text, "[00:01.379]A");
assert.equal(utils.linearTransform("[00:01.378]A", 2, 0).text, "[00:02.756]A");
assert.equal(utils.shiftTimestamps("untimed lyrics", 1).text, "untimed lyrics");
assert.equal(utils.shiftTimestamps("[00:01.23]A", 0).text, "[00:01.23]A");

console.log("LRC timestamp transforms preserve source precision and retain 1ms offsets without truncation.");
