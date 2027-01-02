import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nodeBinary } from "../scripts/suites.ts";
import { loadModels, selectedModels } from "../src/modules/intelligence/formal.ts";

test("checker changes select every contract; delivery inputs and unrelated files stay targeted", () => {
	const root = join(import.meta.dirname, "..");
	const models = loadModels(root);
	const native = JSON.parse(readFileSync(join(root, "formal/replays.json"), "utf8"));
	assert.deepEqual(selectedModels(models, ["src/modules/intelligence/formal-tools.ts"]), [...models.keys()]);
	assert.deepEqual(selectedModels(models, ["README.md", "src/modules/runner/identity.ts"]), ["formal/delivery.tla.ts"]);
	assert.deepEqual(selectedModels(models, ["test/formal-native.ts"]).sort(), Object.keys(native).sort());
	assert.deepEqual(selectedModels(models, ["docs/intelligence.md"]), []);
});

test("a fresh CLI run cannot publish trace success after a mapped source changes", (t) => {
	const root = mkdtempSync(join(tmpdir(), "formal-stale-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const put = (path, text) => writeFileSync(join(root, path), text);
	mkdirSync(join(root, "formal"));
	put("formal/models.json", JSON.stringify({ "job.agent.json": { property: "Job", sources: ["src.ts"] } }));
	put("job.agent.json", JSON.stringify([{ seq: 1, job: "j", type: "create" }, { seq: 2, job: "j", type: "cancel" }]));
	put("src.ts", "initial");
	const binary = nodeBinary();
	const run = (action) => {
		put("check", `${action}\nconsole.log(JSON.stringify({status:"conformant",rule:"Trace",at:2,detail:"two events"}));`);
		const result = spawnSync("bun", ["--no-install", join(import.meta.dirname, "../scripts/formal.ts"), "--fresh"], {
			cwd: root, encoding: "utf8", timeout: 10_000,
			env: { ...process.env, OMO_TLA_STATE_DIR: join(root, "state"), OMO_AGENT_TLA_BIN: binary },
		});
		assert.ifError(result.error);
		return { code: result.status, text: result.stdout + result.stderr };
	};
	const clean = run("");
	assert.equal(clean.code, 0, clean.text);
	assert.match(clean.text, /\[conformant\]/);
	assert.doesNotMatch(clean.text, /contract=Job/);
	const stale = run(`require("node:fs").writeFileSync("src.ts", "changed")`);
	assert.notEqual(stale.code, 0);
	assert.match(stale.text, /\[inconclusive\].*inputs changed/);
	assert.doesNotMatch(stale.text, /\[conformant\]/);
});
