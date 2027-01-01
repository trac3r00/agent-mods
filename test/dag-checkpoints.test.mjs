import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { CHECKPOINT_CACHE, readCheckpoints } from "../src/modules/activity/checkpoints.ts";
import { collectTasks } from "../src/modules/activity/collect.ts";
import { rosterDags } from "../src/modules/dashboard/dags.ts";

const NOW = Date.parse("2026-11-02T01:00:00Z");
const at = new Date(NOW).toISOString();
const roots = [];
const originalRead = fs.readFileSync;
const originalStat = fs.statSync;

afterEach(() => {
	fs.readFileSync = originalRead;
	fs.statSync = originalStat;
	syncBuiltinESMExports();
	for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function store() {
	const root = fs.mkdtempSync(join(tmpdir(), "dag-checkpoints-"));
	roots.push(root);
	const tasks = join(root, "tasks");
	const runs = join(root, "dag", "runs");
	fs.mkdirSync(tasks);
	fs.mkdirSync(runs, { recursive: true });
	return { tasks, runs };
}

function countReads(dir) {
	const reads = [];
	fs.readFileSync = (path, ...rest) => {
		if (String(path).startsWith(dir)) reads.push(path);
		return originalRead(path, ...rest);
	};
	syncBuiltinESMExports();
	return reads;
}

const checkpoint = (state, node = {}, run = {}) => JSON.stringify({
	schemaVersion: 1, runId: "run", parentSessionId: "owner", status: "running", createdAt: at, updatedAt: at, ...run,
	nodes: [{ id: "a", state, prompt: "a long private prompt", ...node }],
});

test("both readers together read an unchanged checkpoint once", () => {
	const { tasks, runs } = store();
	fs.writeFileSync(join(runs, "run.json"), checkpoint("running"));
	const reads = countReads(runs);
	for (let tick = 0; tick < 3; tick++) {
		assert.equal(rosterDags([tasks], "owner", NOW)[0].nodes[0].state, "running");
		assert.equal(collectTasks(NOW, [tasks])[0].state, "running");
	}
	assert.equal(reads.length, 1);
});

test("a replaced checkpoint shows its new state and a deleted one disappears", () => {
	const { tasks, runs } = store();
	const path = join(runs, "run.json");
	fs.writeFileSync(path, checkpoint("running"));
	assert.equal(collectTasks(NOW, [tasks])[0].state, "running");
	fs.writeFileSync(`${path}.tmp`, checkpoint("completed", { output: "built" }));
	fs.renameSync(`${path}.tmp`, path);
	assert.equal(collectTasks(NOW, [tasks])[0].output, "built");
	assert.equal(rosterDags([tasks], "owner", NOW)[0].progress, 1);
	fs.unlinkSync(path);
	assert.deepEqual(collectTasks(NOW, [tasks]), []);
	assert.deepEqual(rosterDags([tasks], "owner", NOW), []);
});

test("a same-size rewrite with its modified time restored is noticed", async () => {
	const { tasks, runs } = store();
	const path = join(runs, "run.json");
	fs.writeFileSync(path, checkpoint("pending"));
	const { atime, mtime } = fs.statSync(path);
	fs.utimesSync(path, atime, mtime);
	assert.equal(rosterDags([tasks], "owner", NOW)[0].nodes[0].state, "pending");
	const changedAt = () => fs.statSync(path, { bigint: true }).ctimeNs;
	const before = changedAt();
	const deadline = performance.now() + 2_000;
	do {
		assert.ok(performance.now() < deadline, "filesystem did not advance the checkpoint change time");
		await new Promise(resolve => setImmediate(resolve));
		fs.writeFileSync(path, checkpoint("running"));
		fs.utimesSync(path, atime, mtime);
	} while (changedAt() === before);
	assert.equal(rosterDags([tasks], "owner", NOW)[0].nodes[0].state, "running");
});

test("revoked access hides checkpoint output even when chmod leaves ctime unchanged", { skip: process.platform === "win32" || process.getuid?.() === 0 }, () => {
	const { tasks, runs } = store();
	const path = join(runs, "run.json");
	fs.writeFileSync(path, checkpoint("completed", { output: "secret" }));
	const { ctimeNs } = originalStat(path, { bigint: true });
	fs.statSync = (file, options) => {
		const stat = originalStat(file, options);
		if (file === path && options?.bigint) stat.ctimeNs = ctimeNs;
		return stat;
	};
	syncBuiltinESMExports();
	assert.equal(collectTasks(NOW, [tasks])[0].output, "secret");
	fs.chmodSync(path, 0o000);
	assert.deepEqual(collectTasks(NOW, [tasks]), []);
	assert.deepEqual(rosterDags([tasks], "owner", NOW), []);
	fs.chmodSync(path, 0o600);
	assert.equal(collectTasks(NOW, [tasks])[0].output, "secret");
});

test("a half-written checkpoint is skipped until it is complete", () => {
	const { tasks, runs } = store();
	const path = join(runs, "run.json");
	const text = checkpoint("running");
	fs.writeFileSync(path, text.slice(0, 40));
	assert.deepEqual(rosterDags([tasks], "owner", NOW), []);
	fs.writeFileSync(path, text);
	assert.equal(rosterDags([tasks], "owner", NOW).length, 1);
});

test("prompts are dropped, and output past the cache limit is complete but read again", () => {
	const { runs } = store();
	const output = "x".repeat(CHECKPOINT_CACHE.chars);
	fs.writeFileSync(join(runs, "large.json"), checkpoint("completed", { output }));
	fs.writeFileSync(join(runs, "small.json"), checkpoint("running"));
	const reads = countReads(runs);
	readCheckpoints(runs);
	const second = readCheckpoints(runs);
	assert.equal(second.find(({ file }) => file === "large.json").raw.nodes[0].output.length, output.length);
	assert.equal(JSON.stringify(second).includes("private prompt"), false);
	assert.deepEqual(reads.map((path) => path.endsWith("large.json")).sort(), [false, true, true]);
});

test("only the most recently used folders stay cached", () => {
	const folders = Array.from({ length: CHECKPOINT_CACHE.directories + 1 }, () => store().runs);
	for (const runs of folders) fs.writeFileSync(join(runs, "run.json"), checkpoint("running"));
	for (const runs of folders) readCheckpoints(runs);
	const reads = countReads(tmpdir());
	readCheckpoints(folders.at(-1));
	assert.equal(reads.length, 0);
	readCheckpoints(folders[0]);
	assert.equal(reads.length, 1);
});

test("tasks keep directory order while the roster is sorted by file name", () => {
	const { tasks, runs } = store();
	for (const name of ["c", "a", "d", "b"]) fs.writeFileSync(join(runs, `${name}.json`), checkpoint("running", {}, { runId: name }));
	const directoryOrder = fs.readdirSync(runs).map((file) => file.replace(".json", ""));
	assert.deepEqual(collectTasks(NOW, [tasks]).map((task) => task.dagRunId), directoryOrder);
	assert.deepEqual(rosterDags([tasks], "owner", NOW).map((run) => run.id), ["a", "b", "c", "d"]);
});
