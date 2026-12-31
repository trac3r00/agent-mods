import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeSlots } from "../src/modules/dashboard/config.ts";
import { agentPaneRenderer, Subagents } from "../src/modules/dashboard/watch.ts";

function setup(t) {
	const root = fs.mkdtempSync(join(tmpdir(), "agent-pane-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const taskDir = join(root, "tasks");
	fs.mkdirSync(taskDir);
	const now = Date.now();
	const options = { dataDir: root, ownerPane: "owner", sessionsDir: join(root, "sessions"), taskDir, now: () => now };
	const put = (id, extra = {}) => fs.writeFileSync(join(taskDir, `${id}.json`), JSON.stringify({
		task_id: id, parent_session_id: "main", status: "running", updated_at: new Date(now).toISOString(), ...extra,
	}));
	return { root, taskDir, now, options, put };
}

test("one open pane follows edits without inspecting unrelated task records on every frame", t => {
	const { root, taskDir, now, options, put } = setup(t);
	for (let i = 0; i < 24; i++) put(`prior-${i}`, { status: "completed" });
	put("st_current", { task_summary: "first task" });
	writeSlots(root, "owner", [{ paneId: "pane", taskId: "st_current", assignedAt: now }]);
	const pane = agentPaneRenderer({ ...options, selfPane: "pane", run: async () => "{}" });
	const original = fs.statSync;
	let unrelated = 0;
	try {
		fs.statSync = (path, ...args) => {
			if (String(path).startsWith(join(taskDir, "prior-"))) unrelated++;
			return original(path, ...args);
		};
		syncBuiltinESMExports();
		assert.match(pane.render(100, 0).join("\n"), /first task/);
		put("st_current", { task_summary: "updated task", status: "completed" });
		assert.match(pane.render(100, 1).join("\n"), /updated task/);
		assert.equal(unrelated, 0);
	} finally {
		fs.statSync = original;
		syncBuiltinESMExports();
	}
});

test("single-task lookup still merges workflow metadata and finds synthetic nodes and moved records", t => {
	const { root, taskDir, now, options, put } = setup(t);
	const runs = join(root, "dag", "runs");
	fs.mkdirSync(runs, { recursive: true });
	put("st_live", { owner: { kind: "dag", runId: "run", nodeId: "a" } });
	fs.writeFileSync(join(runs, "run.json"), JSON.stringify({
		schemaVersion: 1, runId: "run", name: "Build", parentSessionId: "main", status: "running",
		nodes: [{ id: "a", state: "running", taskId: "st_live" }, { id: "b", state: "failed", error: { message: "no route" } }],
	}));
	const agents = new Subagents(options);
	assert.equal(agents.one("st_live", now).dagName, "Build");
	assert.equal(agents.one("dag:run:b", now).output, "no route");
	fs.renameSync(join(taskDir, "st_live.json"), join(taskDir, "alternate.json"));
	assert.equal(agents.one("st_live", now).dagName, "Build");
	fs.writeFileSync(join(taskDir, "bad.json"), "{");
	assert.equal(agents.one("bad", now), undefined);
	put("bad", { status: "completed", updated_at: new Date(now - 86_400_000).toISOString() });
	assert.equal(agents.one("bad", now).state, "done");
});

test("an expired project record cannot hide a running workflow in the global store", t => {
	const { root, now, options } = setup(t);
	const cwd = join(root, "project");
	const home = join(root, "home");
	for (const [key, value] of Object.entries({ HOME: home, OMO_CODING_AGENT_DIR: join(home, ".omo", "agent"), OMO_TASK_DIR: "" })) {
		const previous = process.env[key];
		process.env[key] = value;
		t.after(() => {
			if (previous === undefined) delete process.env[key];
			else process.env[key] = previous;
		});
	}
	const id = "st_12345678";
	const put = (base, status, time, extra) => {
		const dir = join(base, ".omo", "senpi-task", "tasks");
		fs.mkdirSync(dir, { recursive: true });
		const file = join(dir, `${id}.json`);
		fs.writeFileSync(file, JSON.stringify({
			task_id: id, parent_session_id: "main", status, updated_at: new Date(time).toISOString(), ...extra,
		}));
		return file;
	};
	const agents = new Subagents({ ...options, taskDir: undefined });
	put(cwd, "completed", now - 3 * 3_600_000);
	const current = put(home, "running", now, { owner: { kind: "dag", runId: "run", nodeId: "a" } });
	const [active] = agents.of("main", now, cwd);
	assert.equal(active.dagRunId, "run");
	assert.deepEqual(agents.one(id, now, cwd), active);
	fs.unlinkSync(current);
	assert.equal(agents.one(id, now, cwd).state, "done");

	put(cwd, "completed", now - 3 * 3_600_000, { owner: { kind: "dag", runId: "run", nodeId: "a" } });
	const checkpoint = (base, taskId, label) => {
		const runs = join(base, ".omo", "senpi-task", "dag", "runs");
		fs.mkdirSync(runs, { recursive: true });
		fs.writeFileSync(join(runs, "run.json"), JSON.stringify({
			schemaVersion: 1, runId: "run", parentSessionId: "main", status: "running",
			nodes: [{ id: "a", state: "running", taskId, label }],
		}));
	};
	checkpoint(cwd, id, "original");
	checkpoint(home, "st_replacement", "other attempt");
	assert.equal(agents.of("main", now, cwd)[0].summary, "other attempt");
	assert.equal(agents.one(id, now, cwd).state, "done");
	checkpoint(cwd, "st_replacement", "other attempt");
	checkpoint(home, id, "current attempt");
	assert.equal(agents.one(id, now, cwd).summary, "current attempt");
});

test("an expired DAG task follows only its own live checkpoint node", t => {
	const { root, now, options, put } = setup(t);
	const runs = join(root, "dag", "runs");
	fs.mkdirSync(runs, { recursive: true });
	put("st_old", { status: "completed", updated_at: new Date(now - 3 * 3_600_000).toISOString(),
		owner: { kind: "dag", runId: "run", nodeId: "a" } });
	const checkpoint = (taskId, parentSessionId) => fs.writeFileSync(join(runs, "run.json"), JSON.stringify({
		schemaVersion: 1, runId: "run", parentSessionId, status: "running",
		nodes: [{ id: "a", state: "running", taskId, label: "current step" }],
	}));
	const agents = new Subagents(options);
	checkpoint("st_old", "main");
	const selected = agents.one("st_old", now);
	assert.equal(selected.state, "running");
	assert.equal(selected.summary, "current step");
	checkpoint("st_replacement", "main");
	assert.equal(agents.one("st_old", now).state, "done");
	checkpoint("st_old", "unrelated");
	assert.equal(agents.one("st_old", now).state, "done");
});

test("a mismatched filename cannot put another task's output in the selected pane", t => {
	const { now, options, put } = setup(t);
	put("st_selected", { task_id: "st_wrong", task_summary: "unrelated" });
	const agents = new Subagents(options);
	assert.equal(agents.one("st_selected", now), undefined);
	put("st_selected", { task_summary: "correct" });
	assert.equal(agents.one("st_selected", now).summary, "correct");
});

test("a direct pane recovers on the next frame after a failed metadata read", t => {
	const { root, now, options, put } = setup(t);
	put("st_current");
	const sessions = join(root, "children/st_current/sessions/st_current");
	fs.mkdirSync(sessions, { recursive: true });
	fs.writeFileSync(join(sessions, "stamp_child.jsonl"), '{"type":"session","id":"child"}\n');
	let available = false;
	const agents = new Subagents({ ...options, contextWindow: () => {
		if (!available) throw new Error("catalog unavailable");
		return 16384;
	} });
	assert.equal(agents.one("st_current", now), undefined);
	available = true;
	assert.equal(agents.one("st_current", now).contextWindow, 16384);
});
