import assert from "node:assert/strict";
import test from "node:test";
import { rosterAgents } from "../src/modules/dashboard/roster.ts";

test("roster preserves first matching ownership and independent task overrides", () => {
	const tasks = ["a", "b", "c", "d", "e"].map(id => ({ id, state: "queued", depth: 1 }));
	tasks[1].dagRunId = "override";
	tasks[2].dagNodeId = "local";
	tasks[4].state = "stale";
	const dags = [
		{ id: "first", nodes: [{ id: "pending" }, { id: "1", taskId: "a" }, { id: "2", taskId: "a" }, { id: "3", taskId: "b" }] },
		{ id: "later", nodes: [{ id: "4", taskId: "a" }, { id: "5", taskId: "c" }] },
	];
	assert.deepEqual(rosterAgents(tasks, dags).map(row => [row.id, row.dagRunId, row.dagNodeId]), [
		["a", "first", "1"], ["b", "override", "3"], ["c", "later", "local"], ["d", undefined, undefined],
	]);
});

test("a roster refresh reads checkpoint identifiers linearly even for unmatched tasks", () => {
	let reads = 0;
	const tasks = Array.from({ length: 100 }, (_, i) => ({ id: `t${i}`, state: "running", depth: 1 }));
	const nodes = tasks.map((task, i) => ({ id: `n${i}`, get taskId() { reads++; return i % 2 ? task.id : undefined; } }));
	const rows = rosterAgents(tasks, [{ id: "run", nodes }]);
	assert.deepEqual(rows.map(row => row.dagNodeId), tasks.map((_, i) => i % 2 ? `n${i}` : undefined));
	assert.ok(reads <= 4 * nodes.length, `${reads} checkpoint identifiers read for ${nodes.length} nodes`);
});
