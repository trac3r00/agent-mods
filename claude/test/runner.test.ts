import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sandbox, type Sandbox } from "./fixture.ts";

const cli = join(import.meta.dirname, "../src/cli.ts");
const connect = ["runner", "setup", "connect", "ssh"];
const wizard = ["runner", "setup", "wizard"];
const tty = "data:text/javascript,process.stdin.isTTY=process.stdout.isTTY=true";

function run(box: Sandbox, args: readonly string[], answers?: string) {
	const flags = answers === undefined ? [] : ["--import", tty];
	const result = spawnSync(process.execPath, [...flags, cli, ...args], {
		env: { ...box.env, PATH: join(box.root, "bin") }, cwd: box.root,
		input: answers ?? "", encoding: "utf8", timeout: 5000,
	});
	if (result.error) throw result.error;
	return result;
}

void test("agent registration uses the override and refuses a second runner", (t) => {
	const box = sandbox(t);
	box.env.MODS_RUNNER_CONFIG = "custom/fleet.json";
	box.env.AGENT_MODS_NONINTERACTIVE = "1";
	const first = run(box, [...connect, "guest-01"]);
	assert.equal(first.status, 0, first.stderr);
	const path = join(box.root, "custom/fleet.json");
	const before = readFileSync(path, "utf8");
	assert.equal(JSON.parse(before).runners[0].name, "guest-01");
	assert.equal(existsSync(join(box.root, "claude/mods")), false);
	assert.equal(run(box, [...connect, "other"]).status, 1);
	assert.equal(readFileSync(path, "utf8"), before);
});

void test("malformed configuration remains untouched", (t) => {
	const box = sandbox(t);
	const path = box.write("claude/mods/runners.json", "{");
	assert.equal(run(box, [...connect, "guest-01"]).status, 1);
	assert.equal(readFileSync(path, "utf8"), "{");
});

void test("a config created while the wizard waits wins registration", async (t) => {
	const box = sandbox(t);
	const child = spawn(process.execPath, ["--import", tty, cli, ...wizard], {
		env: { ...box.env, PATH: join(box.root, "bin") }, timeout: 5000,
	});
	t.after(() => { child.kill(); });
	const closed = once(child, "close");
	const prompt = await Promise.race([once(child.stdout, "data"), closed.then(() => null)]);
	assert.ok(prompt, "wizard exited before asking");
	const path = box.write("claude/mods/runners.json", "{}");
	child.stdin.end("ssh\nguest-04\n");
	assert.equal((await closed)[0], 1);
	assert.equal(readFileSync(path, "utf8"), "{}");
});

void test("rejects self, unsafe SSH destinations and non-SSH transports before writing", (t) => {
	const box = sandbox(t);
	for (const alias of ["-oFoo", "user@guest", "bad alias", "local", "LOCALHOST.", "127.0.0.2", hostname()]) {
		const result = run(box, [...connect, alias]);
		assert.equal(result.status, 2, alias);
		assert.match(result.stderr, /alias/i);
	}
	assert.equal(run(box, ["runner", "setup", "connect", "pve", "guest"]).status, 2);
	assert.equal(existsSync(join(box.root, "claude/mods")), false);
});

void test("wizard defaults to local, then can register SSH in CLAUDE_CONFIG_DIR", (t) => {
	const box = sandbox(t);
	assert.equal(run(box, wizard, "\n").status, 0);
	assert.equal(existsSync(join(box.root, "claude/mods")), false);
	const result = run(box, wizard, "ssh\nguest-02\n");
	assert.equal(result.status, 0, result.stderr);
	assert.equal(JSON.parse(readFileSync(join(box.root, "claude/mods/runners.json"), "utf8")).runners[0].name, "guest-02");
});

void test("the PVE guest choice registers the guest as an SSH worker", (t) => {
	const box = sandbox(t);
	const result = run(box, wizard, "pve\nguest-03\n");
	assert.equal(result.status, 0, result.stderr);
	assert.equal(JSON.parse(readFileSync(join(box.root, "claude/mods/runners.json"), "utf8")).runners[0].host, "guest-03");
});

if (process.platform !== "win32") {
	for (const mode of ["interactive", "pipe", "opt-out", "failed"] as const) {
		void test(`only a successful first interactive install offers SSH: ${mode}`, (t) => {
			const box = sandbox(t);
			const stub = box.write("bin/claude", `#!/bin/sh
echo '${mode === "failed" ? "[]" : '[{"id":"mods@skills-dir","enabled":true}]'}'
`);
			chmodSync(stub, 0o700);
			if (mode === "opt-out") box.env.AGENT_MODS_NONINTERACTIVE = "1";
			const answers = mode === "pipe" ? undefined : "ssh\nguest-03\n";
			const result = run(box, ["install"], answers);
			assert.equal(result.status, mode === "failed" ? 1 : 0, result.stderr);
			assert.equal(existsSync(join(box.root, "claude/mods/runners.json")), mode === "interactive");
			if (mode === "interactive") {
				box.env.MODS_RUNNER_CONFIG = "second.json";
				assert.equal(run(box, ["install"], answers).status, 0);
				assert.equal(existsSync(join(box.root, "second.json")), false);
			}
		});
	}
}
