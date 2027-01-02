import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { env, repo } from "../skills/max-build/test/harness-project.mjs";

const cli = fileURLToPath(new URL("../agent-mods.mjs", import.meta.url));
const files = {
	"sum.mjs": "export const sum = (a,b) => a-b;\n",
	"sum.test.mjs": `import { test } from "node:test";
import assert from "node:assert/strict";
import { sum } from "./sum.mjs";
test("adds", () => assert.equal(sum(3, 2), 5));`,
};
const runner = `import { readFileSync } from "node:fs";
const job = JSON.parse(readFileSync(0, "utf8"));
const skill = readFileSync(job.instructions, "utf8");
if (!skill.includes("name: " + job.skill) || !job.paths.length || process.cwd() !== job.project) process.exit(3);
console.log(JSON.stringify({ skill: job.skill, status: "passed", evidence: job.paths.join(",") }));`;

function verify(root, ...args) {
	const p = spawnSync(process.execPath, [cli, "verify", "--project", root, "--json", ...args],
		{ env, encoding: "utf8", timeout: 30_000 });
	assert.ifError(p.error);
	assert.match(p.stdout, /^\{/, p.stderr || p.stdout.slice(0, 120));
	return { code: p.status, ...JSON.parse(p.stdout) };
}

test("a new project can detect a failing test before its first commit", t => {
	const root = mkdtempSync(join(tmpdir(), "verify-first-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	execFileSync("git", ["init", "-q", root], { env });
	for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
	const result = verify(root);
	assert.equal(result.code, 1, result.error);
	assert.equal(result.tests[0].status, "failed");
});

test("one call runs the affected test and asks for real-path evidence, even without an adapter", t => {
	const r = repo(t, files);
	r.put("sum.mjs", "export const sum = (a,b) => a+b;\n");
	const pending = verify(r.root);
	assert.equal(pending.tests[0].status, "passed");
	assert.equal(pending.code, 1);
	assert.equal(pending.status, "incomplete");
	assert.deepEqual(pending.skills.map(s => [s.skill, s.status]), [["max-qa", "missing"]]);
	r.put(".git/skill driver.mjs", runner);
	const ok = verify(r.root, "--runner", join(r.root, ".git/skill driver.mjs"));
	assert.equal(ok.code, 0);
	assert.equal(ok.status, "passed");
	assert.equal(ok.skills[0].evidence, "sum.mjs");
});

test("passing reviews alone cannot certify an untested module", t => {
	const r = repo(t);
	r.put("layers.ts", "export const layers = 3;\n");
	r.put(".git/driver.mjs", runner);
	const result = verify(r.root, "--runner", join(r.root, ".git/driver.mjs"));
	assert.deepEqual(result.unreached, ["layers.ts"]);
	assert.deepEqual(result.skills.map(s => s.status), ["passed", "passed"]);
	assert.equal(result.status, "incomplete");
	assert.equal(result.code, 1);
});

test("passing skill reports cannot mask slop or a test failure", t => {
	const r = repo(t, files);
	r.put("sum.mjs", "export const sum = (a,b) => a*b;\n");
	r.put("unused.mjs", "try { work(); } catch {}\n");
	r.put(".git/driver.mjs", runner);
	const result = verify(r.root, "--runner", join(r.root, ".git/driver.mjs"));
	assert.equal(result.code, 1);
	assert.equal(result.status, "failed");
	assert.equal(result.tests[0].status, "failed");
	assert.ok(result.slop.some(f => f.path === "unused.mjs"));
	assert.deepEqual(result.unreached, ["unused.mjs"]);
	assert.deepEqual(result.skills.map(s => [s.skill, s.status]), [["max-build", "passed"], ["max-test", "passed"], ["max-qa", "passed"]]);
});

test("empty change, invalid evidence and changes during review never go green", t => {
	const r = repo(t);
	assert.equal(verify(r.root).status, "incomplete");
	r.put("test/data.txt", "new expected output");
	const fixture = verify(r.root);
	assert.equal(fixture.status, "incomplete");
	assert.deepEqual(fixture.skills.map(s => s.skill), ["max-test"]);
	const path = ".git/driver.mjs";
	r.put("demo.py", "print(1)\n");
	r.put(path, "console.log('{}');");
	const invalid = verify(r.root, "--runner", join(r.root, path));
	assert.equal(invalid.code, 1);
	assert.ok(invalid.skills.some(s => s.skill === "max-test" && s.status === "error"));
	r.put(path, `${runner}\nimport { writeFileSync } from "node:fs"; writeFileSync("demo.py", "print(2)");`);
	const changed = verify(r.root, "--runner", join(r.root, path));
	assert.equal(changed.code, 1);
	assert.equal(changed.stale, true);
	assert.equal(readFileSync(join(r.root, "demo.py"), "utf8"), "print(2)");
	assert.equal(verify(r.root, "--runner", "relative").code, 2);
});
