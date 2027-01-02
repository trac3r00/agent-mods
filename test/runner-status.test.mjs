import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { rosterRunners } from "../src/modules/dashboard/roster.ts";
import { applyRunnerRequest } from "../src/modules/dashboard/runner-requests.ts";
import { runnerCommand, statusLines } from "../src/modules/runner/cli.ts";
import { DEFAULT_CONFIG, writeRunnerConfig } from "../src/modules/runner/config.ts";
import { HandoffWatch, readStatusCache, writeStatusCache } from "../src/modules/runner/handoffs.ts";
import { recordSpace, spacesPath } from "../src/modules/runner/launch.ts";

const jobId = "11111111-1111-4111-8111-111111111111";

function fleet(t) {
	const data = mkdtempSync(join(tmpdir(), "runner-observation-"));
	const override = process.env.OMO_RUNNER_CONFIG;
	delete process.env.OMO_RUNNER_CONFIG;
	t.after(() => {
		if (override !== undefined) process.env.OMO_RUNNER_CONFIG = override;
		rmSync(data, { recursive: true, force: true });
	});
	const runner = { name: "one", hcVia: "relay" };
	const other = { name: "two" };
	writeRunnerConfig(join(data, "config-omo-runner.json"), { ...DEFAULT_CONFIG, runners: [runner, other] });
	const cwd = "/work/repo";
	recordSpace(spacesPath(data), { runner: "one", jobId, remoteDir: cwd, paneId: "p", workspaceId: "w", openedAt: 1 });
	const running = { runner, up: true, checkedAt: 200, sessions: [{ id: jobId, cwd, live: true, title: "task", file: "", last: "", lastAt: 150 }] };
	const offline = { runner, up: false, checkedAt: 100, sessions: [], error: "disconnected" };
	const panel = () => JSON.parse(readFileSync(join(data, "runner", "panel.json"), "utf8"))[0];
	return { data, running, offline, other, panel };
}

test("a delayed fleet result cannot undo recovery or lose another host's fresh observation", async t => {
	const { data, running, offline, other, panel } = fleet(t);
	const batch = Promise.withResolvers();
	const watch = new HandoffWatch(data, () => batch.promise, true, async () => []);
	watch.rows(100);
	writeStatusCache(data, [running], 200);
	batch.resolve([offline, { runner: other, up: true, sessions: [], checkedAt: 300 }]);
	await watch.settled();
	assert.deepEqual(watch.hosts(301).map(host => host.reachable), [true, true]);
	assert.equal(rosterRunners(watch.rows(301))[0].state, "running");
	assert.equal(panel().state, "running");
	assert.equal(panel().checkedAt, 200);
	assert.equal(readStatusCache(data).at, 200);
});

test("a new outage stands against older success, but a later recovery remains visible", async t => {
	const { data, running, offline, panel } = fleet(t);
	writeStatusCache(data, [running], 200);
	writeStatusCache(data, [{ ...offline, checkedAt: 400 }], 400);
	writeStatusCache(data, [running], 500);
	const watch = new HandoffWatch(data);
	assert.equal(watch.hosts(501)[0].reachable, false);
	assert.equal(panel().state, "offline");
	assert.equal(panel().checkedAt, 400);
	assert.equal(readStatusCache(data).at, 400);
	assert.equal(readStatusCache(data).statuses[0].sessions[0].id, jobId);
	writeStatusCache(data, [{ ...running, checkedAt: 600 }], 600);
	assert.equal(watch.hosts(601)[0].reachable, true);
});

test("a log refresh uses the newer live observation if its own result arrives late", async t => {
	const { data, running, other, panel } = fleet(t);
	writeStatusCache(data, [running, { runner: other, up: true, sessions: [], checkedAt: 150 }], 200);
	const wait = Promise.withResolvers();
	const refresh = applyRunnerRequest({ op: "log", action: "runner", runnerId: `one:${jobId}` }, {
		dataDir: data, cwd: "/work/repo", now: () => 300, exec: () => wait.promise,
	});
	writeStatusCache(data, [{ ...running, checkedAt: 400 }, { runner: other, up: false, sessions: [], checkedAt: 400 }], 400);
	wait.resolve({ code: 1, stderr: "old disconnect", stdout: "" });
	await refresh;
	assert.equal(panel().state, "running");
	assert.deepEqual(new HandoffWatch(data).hosts(401).map(r => r.reachable), [true, false]);
});

test("two offline observations retain the later timestamp and diagnostic in either order", t => {
	const { data, offline, panel } = fleet(t);
	const later = { ...offline, checkedAt: 200, error: "current outage" };
	for (const status of [offline, later, offline]) writeStatusCache(data, [status], status.checkedAt);
	assert.equal(panel().checkedAt, 200);
	assert.equal(new HandoffWatch(data).hosts(201)[0].detail, "current outage");
});

test("equal-time refreshes and a newly configured route can both replace a host's state", t => {
	const { data, running, offline, panel } = fleet(t);
	writeStatusCache(data, [running], 200);
	writeStatusCache(data, [{ ...offline, checkedAt: 200 }], 200);
	assert.equal(panel().state, "offline");
	const replacement = { name: "one", hcVia: "other" };
	writeRunnerConfig(join(data, "config-omo-runner.json"), { ...DEFAULT_CONFIG, runners: [replacement] });
	assert.equal(new HandoffWatch(data).hosts(301)[0].reachable, null);
	writeStatusCache(data, [{ ...running, checkedAt: 100, runner: replacement }], 300);
	assert.equal(new HandoffWatch(data).hosts(301)[0].reachable, true);
	assert.equal(panel().state, "running");
});

test("retired gateways cannot evict the configured route even if they finish later", t => {
	const { data, running, offline, other, panel } = fleet(t);
	const retired = { ...offline, runner: { name: "one", hcVia: "previous" } };
	writeStatusCache(data, [retired], 100);
	assert.deepEqual(readStatusCache(data).statuses, []);
	writeStatusCache(data, [running], 200);
	for (const checkedAt of [100, 250, 200]) {
		writeStatusCache(data, [
			{ ...retired, checkedAt },
			{ runner: other, checkedAt: 300, up: true, sessions: [] },
		], 300);
		assert.deepEqual(new HandoffWatch(data).hosts(301).map(host => host.reachable), [true, true]);
		assert.equal(panel().state, "running");
		assert.equal(panel().checkedAt, 200);
	}
});

test("unreadable status keeps retry identity without reporting old sessions as live", async t => {
	const { data, running, panel } = fleet(t);
	writeStatusCache(data, [running], 200);
	let output = "";
	const code = await runnerCommand(["status", "--json"], {
		dataDir: data, out: text => { output = text; },
		exec: async () => ({ code: 0, stdout: "not-json", stderr: "" }),
	});
	const [status] = JSON.parse(output);
	assert.equal(status.up, true);
	assert.match(status.error, /unreadable/);
	assert.equal(status.sessions[0].id, jobId);
	assert.equal(status.sessions[0].live, false);
	assert.equal(code, 1);
	assert.match(statusLines([status])[0], /unreadable/);
	assert.equal(panel().state, "unknown");
	assert.equal(new HandoffWatch(data).hosts()[0].sessions, null);
});
