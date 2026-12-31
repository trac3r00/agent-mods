import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withLive } from "../src/modules/activity/collect.ts";
import { SessionLocator } from "../src/modules/activity/detail.ts";
import { Subagents } from "../src/modules/dashboard/watch.ts";

function setup(t) {
	const root = fs.mkdtempSync(join(tmpdir(), "session-discovery-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	const sessionsDir = join(root, "sessions");
	const taskDir = join(root, "tasks");
	const project = join(sessionsDir, "project");
	fs.mkdirSync(project, { recursive: true });
	fs.mkdirSync(taskDir);
	const now = Date.now();
	const tasks = Array.from({ length: 8 }, (_, i) => {
		const id = `st_${i}`;
		const childSessionId = `child_${i}`;
		fs.writeFileSync(join(taskDir, `${id}.json`), JSON.stringify({
			task_id: id, parent_session_id: "parent", child_session_id: childSessionId, status: "running", updated_at: new Date(now).toISOString(),
		}));
		return { id, childSessionId, state: "running" };
	});
	const agents = new Subagents({ dataDir: root, ownerPane: "owner", sessionsDir, taskDir, contextWindow: () => 200 });
	const source = { locator: new SessionLocator(sessionsDir), contextWindow: () => 200 };
	const save = (path, input) => fs.writeFileSync(path, JSON.stringify({ type: "message", message: {
		role: "assistant", usage: { input }, content: [{ type: "text", text: "reply" }],
	} }) + "\n");
	return { root, project, save, dashboard: () => agents.of("parent", now), activity: () => withLive(tasks, source) };
}

for (const surface of ["activity", "dashboard"]) {
	test(`${surface} lists each project only once per refresh and immediately discovers a formerly missing log`, t => {
		const fixture = setup(t);
		const refresh = fixture[surface];
		const original = fs.readdirSync;
		let listings = 0;
		try {
			fs.readdirSync = (path, ...args) => {
				if (path === fixture.project) listings++;
				return original(path, ...args);
			};
			syncBuiltinESMExports();
			assert.equal(refresh().filter(task => task.live).length, 0);
			assert.equal(listings, 1);
			fixture.save(join(fixture.project, "stamp_child_4.jsonl"), 50);
			assert.equal(refresh().find(task => task.id === "st_4").live.contextTokens, 50);
			assert.equal(listings, 2);
		} finally {
			fs.readdirSync = original;
			syncBuiltinESMExports();
		}
	});
}

test("newer child-local logs supersede the global fallback without leaking to siblings", t => {
	const { root, project, save, dashboard } = setup(t);
	save(join(project, "stamp_child_2.jsonl"), 10);
	const row = () => dashboard().find(task => task.id === "st_2");
	assert.equal(row().live.contextTokens, 10);
	const local = join(root, "children/st_2/sessions/st_2");
	fs.mkdirSync(local, { recursive: true });
	save(join(local, "a_child_2.jsonl"), 20);
	save(join(local, "b_resumed.jsonl"), 30);
	assert.equal(row().live.contextTokens, 30);
	assert.equal(dashboard().filter(task => task.live).length, 1);
});
