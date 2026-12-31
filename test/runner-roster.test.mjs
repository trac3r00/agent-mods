import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_CONFIG, writeRunnerConfig } from "../src/modules/runner/config.ts";
import { HandoffWatch, statusCachePath, writeStatusCache } from "../src/modules/runner/handoffs.ts";
import { applyRunnerRequest, canPullRunner, runnerRoster } from "../src/modules/dashboard/runner-requests.ts";

function fixture(t) {
	const root = fs.mkdtempSync(join(tmpdir(), "runner-roster-"));
	const config = join(root, "config-omo-runner.json");
	const prior = process.env.OMO_RUNNER_CONFIG;
	process.env.OMO_RUNNER_CONFIG = config;
	t.after(() => {
		if (prior === undefined) delete process.env.OMO_RUNNER_CONFIG;
		else process.env.OMO_RUNNER_CONFIG = prior;
		fs.rmSync(root, { recursive: true, force: true });
	});
	const runner = { name: "fixture" };
	writeRunnerConfig(config, { ...DEFAULT_CONFIG, runners: [runner] });
	const sessions = Array.from({ length: 6 }, (_, i) => ({
		id: `s${i}`, title: `job ${i}`, cwd: "/home/user/src/repo", live: false, lastAt: 100,
		file: `/home/user/.omo/agent/sessions/p/s${i}.jsonl`,
	}));
	fs.mkdirSync(join(root, "runner"));
	fs.writeFileSync(join(root, "runner", "spaces.json"), JSON.stringify(sessions.map((s, i) => ({
		sessionId: s.id, remoteDir: "~/src/repo", runner: runner.name, paneId: `p${i}`, openedAt: 100 - i,
	}))));
	const status = { runner, sessions, checkedAt: 100, up: true };
	writeStatusCache(root, [status], 100);
	return { root, config, status };
}

test("all runner rows, host counts and pull eligibility come from one fresh snapshot per frame", t => {
	const { root, config, status } = fixture(t);
	const watch = new HandoffWatch(root, async () => [], true, async () => []);
	const reads = new Map([[config, 0], [statusCachePath(root), 0]]);
	const original = fs.readFileSync;
	try {
		fs.readFileSync = (path, ...args) => {
			if (reads.has(path)) reads.set(path, reads.get(path) + 1);
			return original(path, ...args);
		};
		syncBuiltinESMExports();
		const first = runnerRoster(watch, root, "/local/repo", 100);
		assert.deepEqual(first.runners.map(row => row.canPull), Array(6).fill(true));
		assert.deepEqual(first.runnerHosts, [{ host: "fixture", reachable: true, sessions: 6, liveSessions: 0 }]);
		assert.deepEqual([...reads.values()], [1, 1]);
		writeStatusCache(root, [{ ...status, up: false, error: "link lost" }], 101);
		const offline = runnerRoster(watch, root, "/local/repo", 101);
		assert.deepEqual(offline.runners.map(row => row.canPull), Array(6).fill(false));
		assert.equal(offline.runnerHosts[0].detail, "link lost");
		assert.deepEqual([...reads.values()], [2, 2]);
		writeStatusCache(root, [status], 102);
		assert.equal(canPullRunner(root, "fixture:s0", "/local/repo"), true);
		writeRunnerConfig(config, { ...DEFAULT_CONFIG, runners: [] });
		assert.equal(canPullRunner(root, "fixture:s0", "/local/repo"), false);
		assert.deepEqual(runnerRoster(watch, root, "/local/repo", 103).runnerHosts, []);
	} finally {
		fs.readFileSync = original;
		syncBuiltinESMExports();
	}
});

test("a missing status file stays unknown during a shared probe, then recovers", async t => {
	const { root, status } = fixture(t);
	fs.unlinkSync(statusCachePath(root));
	const next = Promise.withResolvers();
	let probes = 0;
	const watch = new HandoffWatch(root, async () => { probes++; return next.promise; }, true, async () => []);
	const frame = () => runnerRoster(watch, root, "/local/repo", 105);
	assert.equal(frame().runnerHosts[0].detail, "Not checked yet");
	assert.equal(frame().runners[0].canPull, false);
	assert.equal(probes, 1);
	next.resolve([status]);
	await watch.settled();
	assert.equal(frame().runners[0].canPull, true);
	assert.equal(probes, 1);
});

test("a late probe for a reused runner name cannot expose sessions or authorize a queued request", async t => {
	const { root, config, status } = fixture(t);
	const pending = Promise.withResolvers();
	const watch = new HandoffWatch(root, () => pending.promise, true, async () => []);
	const cwd = "/local/repo";
	const runnerId = "fixture:s0";
	const configure = runner => writeRunnerConfig(config, { ...DEFAULT_CONFIG, runners: [runner] });
	configure({ name: "fixture", host: "fixture" });
	const first = runnerRoster(watch, root, cwd, 60_100);
	assert.equal(first.runners[0].canPull, true);
	const replacement = { name: "fixture", host: "other" };
	configure(replacement);
	pending.resolve([{ ...status, checkedAt: 60_100 }]);
	await watch.settled();

	let attempts = 0;
	const exec = async () => { attempts++; return { code: 1, stdout: "", stderr: "unexpected remote call" }; };
	const checkBlocked = async () => {
		const stale = runnerRoster(watch, root, cwd, 60_101);
		assert.deepEqual(stale.runners.map(row => row.id), []);
		assert.equal(canPullRunner(root, runnerId, cwd), false);
		assert.equal(stale.runnerHosts[0].reachable, null);
		for (const op of ["pull", "log", "retry"]) {
			await assert.rejects(applyRunnerRequest({ action: "runner", op, runnerId }, { dataDir: root, cwd, exec }));
		}
		assert.equal(attempts, 0);
	};
	await checkBlocked();
	configure({ name: "fixture", computeVia: "relay" });
	await checkBlocked();

	configure(replacement);
	writeStatusCache(root, [{ ...status, runner: replacement, checkedAt: 60_102 }], 60_102);
	assert.equal(runnerRoster(watch, root, cwd, 60_102).runners[0].canPull, true);
});
