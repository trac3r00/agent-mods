import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("../scripts/mobile.mjs", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "mobile-test-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const file = (path, text) => {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
	return path;
};

/** A stand-in OpenPeach that records every call and fails to build. */
const calls = join(temp, "calls.log");
const openpeach = file(join(temp, "openpeach.mjs"), `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(calls)}, process.argv[2] + "\\n");
if (process.argv[2] === "--version") console.log("openpeach v0.0.0");
else { console.error("Error: Bundle failed"); process.exit(1); }
`);
const flow = file(join(temp, "flow.json"), JSON.stringify([{ tap: "add" }]));
const mobile = join(temp, "app");
file(join(mobile, "package.json"), JSON.stringify({ dependencies: { "react-native": "*" } }));

/** Chrome only has to exist here: no case gets as far as starting it. */
function run(project, out, env = {}) {
	rmSync(calls, { force: true });
	const result = spawnSync(process.execPath, [runner, "run", project, flow, "--out", out], {
		encoding: "utf8", env: { ...process.env, OPENPEACH_BIN: openpeach, AGENT_MODS_CHROME: process.execPath, ...env },
	});
	return { code: result.status, stderr: result.stderr, called: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
}

test("a project that is not mobile starts nothing and writes nothing", () => {
	const web = join(temp, "web");
	file(join(web, "package.json"), JSON.stringify({ dependencies: { react: "*", "react-dom": "*" } }));
	const out = join(temp, "web-out");
	const result = run(web, out);
	assert.equal(result.code, 2);
	assert.deepEqual(result.called, []);
	assert.equal(existsSync(out), false);
});

test("a missing tool means not run, never a pass", () => {
	for (const env of [{ OPENPEACH_BIN: join(temp, "absent") }, { AGENT_MODS_CHROME: join(temp, "absent") }]) {
		const out = join(temp, "absent-out");
		const result = run(mobile, out, env);
		assert.equal(result.code, 3, result.stderr);
		assert.deepEqual(result.called, []);
		assert.equal(existsSync(out), false);
	}
});

test("a failed build is a tool error that keeps what the builder said", () => {
	const out = join(temp, "broken-out");
	const result = run(mobile, out);
	assert.equal(result.code, 4, result.stderr);
	const evidence = JSON.parse(readFileSync(join(out, "evidence.json"), "utf8"));
	assert.equal(evidence.result, "tool error");
	assert.match(evidence.toolError, /Bundle failed/);
	assert.equal(evidence.realDevice, "not run");
	assert.deepEqual(evidence.steps.map(step => step.status), ["not run"]);
});

test("a directory that already holds work is left alone", () => {
	const out = join(temp, "kept");
	file(join(out, "notes.txt"), "mine");
	const result = run(mobile, out);
	assert.equal(result.code, 2);
	assert.deepEqual(result.called, []);
	assert.deepEqual(readdirSync(out), ["notes.txt"]);
	assert.equal(readFileSync(join(out, "notes.txt"), "utf8"), "mine");
});
