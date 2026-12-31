import assert from "node:assert/strict";
import test from "node:test";
import { renderActivity } from "../src/modules/activity/render.ts";
import { Screen } from "../src/shared/screen.ts";

const at = Date.UTC(2026, 10, 4, 12);
const snapshot = {
	at, herdr: true,
	tasks: Array.from({ length: 12 }, (_, i) => ({
		id: `t${i}`, name: `task-${i}`, summary: `한글 🚀 ${i}`, depth: 1, updatedAt: at,
		state: i === 2 ? "stale" : "running", stats: { totalTokens: 2300 },
	})),
	agents: Array.from({ length: 5 }, (_, i) => ({
		paneId: `p${i}`, title: `engine-${i}`, status: "working", focused: i === 1,
	})),
};

test("the activity viewport is the exact full-output prefix, including cuts inside a task and after resize", () => {
	const options = { selectedTask: "t3", selectedPane: "p1", quota: ["Claude 12%", "Codex 34%"] };
	for (const width of [12, 40, 100]) {
		const render = view => renderActivity(snapshot, width, 3, ["controls"], view);
		const full = render(options);
		const output = { rows: 0, columns: width + 1, write: value => { output.frame = value; } };
		const screen = new Screen(output);
		for (const rows of [1, 6, 8, 11, 30, 42, 47, 60, 3]) {
			output.rows = rows;
			const clipped = render({ ...options, maxRows: rows });
			assert.deepEqual(clipped, full.slice(0, rows));
			screen.draw(full);
			assert.equal(screen.draw(clipped), false);
		}
	}
});

test("hidden workers still count toward the totals without formatting their task or pane text", () => {
	let formatted = 0;
	const view = {
		...snapshot,
		tasks: [...snapshot.tasks, { ...snapshot.tasks[0], id: "hidden", get summary() { formatted++; return "hidden"; } }],
		agents: [...snapshot.agents, { ...snapshot.agents[0], paneId: "hidden", get title() { formatted++; return "hidden"; } }],
	};
	const lines = renderActivity(view, 100, 0, [], { maxRows: 8 });
	assert.match(lines[0], /12 running/);
	assert.match(lines[0], /6 working/);
	assert.equal(formatted, 0);
});
