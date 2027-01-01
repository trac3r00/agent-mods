import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { registerCommands } from "../src/modules/harness/commands.ts";
import { runCheck } from "../src/shared/harness.ts";

const bin = join(import.meta.dirname, "../bin/agent-mods.ts");
const formal = join(import.meta.dirname, "../scripts/formal.ts");
function checkout(t) {
	const cwd = mkdtempSync(join(tmpdir(), "harness-graph-"));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	execFileSync("git", ["init", "-q"], { cwd });
	const put = (path, text) => {
		mkdirSync(dirname(join(cwd, path)), { recursive: true });
		writeFileSync(join(cwd, path), text);
	};
	const env = { ...process.env, OMO_TLA_STATE_DIR: join(cwd, "state") };
	const cli = (...args) => spawnSync("bun", ["--no-install", ...args], { cwd, env, encoding: "utf8", timeout: 10_000 });
	const json = (...args) => {
		const child = cli(...args);
		assert.ifError(child.error);
		assert.equal(child.status, 0, child.stderr);
		return JSON.parse(child.stdout);
	};
	return { cwd, put, cli, json };
}

test("graph connects modules, exports and tests across a cycle and refreshes uncommitted edges", t => {
	const { put, json } = checkout(t);
	put("core/item.ts", 'export { run } from "../ui/run.js";\nexport function item() { throw Error("not executed"); }');
	put("ui/run.ts", 'import {item} from "../core/item.js";\nexport const run = item;');
	put("test/support.ts", 'import "../ui/run.ts";');
	put("test/run.test.ts", 'import "./support.ts";');
	put("test/item.test.ts", 'import "../core/item.ts";');
	put("dist/old.js", 'import "../core/item.ts";');
	put(".gitignore", "scratch/\n");
	put("scratch/probe.ts", 'import "../core/item.ts";');
	const repo = json(bin, "graph", "--json");
	assert.equal(repo.nodes.length, 5);
	assert.deepEqual(repo.boundaries, [
		{ from: "core", to: "ui", count: 1 }, { from: "ui", to: "core", count: 1 },
	]);
	const lookup = () => json(bin, "graph", "--json", "./core/item.ts");
	const before = lookup();
	const item = before.queries[0];
	assert.equal(before.manifest, false);
	assert.deepEqual(item.exports.sort(), ["item", "run"]);
	assert.deepEqual(item.tests, [["test/item.test.ts", "core/item.ts"], ["test/run.test.ts", "test/support.ts", "ui/run.ts", "core/item.ts"]]);
	assert.deepEqual(item.cycle, ["core/item.ts", "ui/run.ts", "core/item.ts"]);
	put("ui/run.ts", '// import "../core/item.ts";\nexport const run = 1;');
	const after = lookup();
	assert.notEqual(after.fingerprint, before.fingerprint);
	assert.deepEqual(after.queries[0].tests, [["test/item.test.ts", "core/item.ts"]]);
	assert.deepEqual(after.queries[0].usedBy, []);
});

test("explain distinguishes a transitive candidate from a selected model without starting a checker", t => {
	const { cwd, put, cli, json } = checkout(t);
	put("formal/models.json", JSON.stringify({ "gate.tla": { sources: ["app.ts"], replay: "test/app.test.ts" } }));
	put("app.ts", 'export * from "./leaf.js";');
	put("leaf.ts", "export const leaf = 1;");
	put("test/app.test.ts", 'import "../app.ts";');
	const paths = ["leaf.ts", "gate.cfg", "test/app.test.ts", "missing.ts"];
	const result = json(formal, "--explain", "--json", "--changed", ...paths);
	const [leaf, cfg, replay, missing] = result.queries;
	assert.deepEqual(leaf.selected, []);
	assert.deepEqual(leaf.candidates, [{ model: "gate.tla", via: ["app.ts", "leaf.ts"] }]);
	assert.deepEqual(cfg.selected, ["gate.tla"]);
	assert.deepEqual(replay.selected, ["gate.tla"]);
	assert.equal(missing.indexed, false);
	assert.deepEqual(missing.selected, []);
	assert.equal(existsSync(join(cwd, "state")), false);
	assert.equal(cli(formal, "--explain", "--replay").status, 2);
	assert.equal(cli(bin, "graph", "../escape.ts").status, 2);
	const python = action => {
		put("formal/models.json", JSON.stringify({ "queue.tla.py": { property: "Safe", sources: ["queue.py"], actions: [action] } }));
		return json(formal, "--explain", "--json", "--changed", "queue.py");
	};
	const advance = python("advance"), reset = python("reset");
	assert.notEqual(advance.fingerprint, reset.fingerprint);
	assert.deepEqual(reset.models[0].python.actions, ["reset"]);
	put("formal/models.json", "{");
	assert.equal(cli(bin, "graph", "--json").status, 2);
});

test("the slash command reads only a trusted graph and reports failure without starting a model", async t => {
	const { cwd, put } = checkout(t);
	put("file name.ts", "export function total() {}");
	const commands = new Map();
	registerCommands({ on() {}, registerCommand: (name, command) => commands.set(name, command) }, runCheck);
	const notices = [];
	const ctx = { cwd, mode: "tui", ui: { notify: (text, level) => notices.push({ text, level }) } };
	const invoke = trusted => commands.get("harness").handler("graph file name.ts", { ...ctx, isProjectTrusted: () => trusted });
	await invoke(false);
	assert.equal(notices.length, 1);
	assert.equal(notices.at(-1).level, "warning");
	assert.doesNotMatch(notices.at(-1).text, /total/);
	await invoke(true);
	assert.equal(notices.at(-1).level, "info");
	assert.match(notices.at(-1).text, /total/);
});
