import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/swarm.mjs", import.meta.url));
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const PLAN = ".omo/swarm/demo/plan.json";

const unit = (id, extra = {}) => ({ id, goal: `make ${id}`, files: [`src/${id}.txt`], steps: [`write ok to src/${id}.txt`], check: `grep -qx ok src/${id}.txt`, ...extra });
const plan = (units, extra = {}) => ({ goal: "all parts say ok", direction: ["the word is ok"], finalCheck: "test $(cat src/*.txt | sort -u) = ok", units, ...extra });

function project(t, content) {
  const root = mkdtempSync(join(tmpdir(), "swarm-"));
  const home = mkdtempSync(join(tmpdir(), "swarm-home-"));
  t.after(() => [root, home].forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const run = (args, { entry = script, omoHome = home } = {}) => {
    const r = spawnSync(process.execPath, [entry, ...args], { cwd: root, env: { ...env, OMO_HOME: omoHome }, encoding: "utf8", timeout: 20_000 });
    assert.equal(r.error, undefined);
    return { code: r.status, out: r.stdout.trim().split("\n").filter(Boolean), err: r.stderr.trim().split("\n").filter(Boolean) };
  };
  const swarm = (command, ...args) => run([command, PLAN, ...args]);
  const status = () => {
    const r = swarm("status");
    const value = JSON.parse(r.out.join("\n"));
    assert.equal(r.code, value.state === "accepted" ? 0 : 1);
    return { ...value, record: value.receipt ? JSON.parse(readFileSync(value.receipt, "utf8")) : null };
  };
  git("init", "-q", "-b", "main");
  put("README.md", "demo\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  put(PLAN, JSON.stringify(content));
  return { root, home, git, put, swarm, run, status };
}

test("a sound plan starts in dependency waves", (t) => {
  const p = project(t, plan([unit("a"), unit("b"), unit("c", { dependsOn: ["a", "b"] })]));
  assert.deepEqual(p.swarm("start"), { code: 0, out: ["wave 1: a b", "wave 2: c"], err: [] });
  assert.equal(p.swarm("start").code, 2);
});

for (const [name, content, message] of [
  ["two owners for one file", plan([unit("a"), unit("b", { files: ["./src/a.txt"] })]), "b: src/a.txt already belongs to a; give each file one owner"],
  ["a unit too wide for a small model", plan([unit("a", { files: ["1", "2", "3", "4"] })]), "a: 4 files is too wide for a small model; split it to 3 or fewer"],
  ["a check that cannot fail", plan([unit("a", { check: "echo done" })]), "a: check must be a command that fails when the unit is wrong"],
  ["a large-model lane", plan([unit("a", { category: "ultrabrain" })]), "a: category ultrabrain is not quick; keep judgment with the lead"],
  ["an escalation lane", plan([unit("a", { category: "unspecified-low" })]), "a: category unspecified-low is not quick; keep judgment with the lead"],
  ["a model override", plan([unit("a", { category: "quick", model: "vendor/expensive" })]), "a: model overrides are not allowed"],
  ["no settled direction", plan([unit("a")], { direction: [] }), "plan: direction needs at least one decision the workers must follow"],
  ["no check on the combined result", plan([unit("a")], { finalCheck: "true" }), "plan: finalCheck must be a command that can fail on the combined result"],
  ["a dependency cycle", plan([unit("a", { dependsOn: ["b"] }), unit("b", { dependsOn: ["a"] })]), "plan: dependsOn forms a cycle"],
  ["a path outside the project", plan([unit("a", { files: ["../x"] })]), "a: ../x must be an exact path inside the project"],
]) test(`start refuses ${name}`, (t) => {
  assert.deepEqual(project(t, content).swarm("start"), { code: 1, out: [], err: [message] });
});

test("a batch emits only the requested quick workers from the locked wave, including retries", (t) => {
  const content = plan([unit("a"), unit("b", { category: "quick" }), unit("c", { dependsOn: ["a"] })]);
  const p = project(t, content);
  writeFileSync(join(p.home, "omo.jsonc"), `{
    "models": { "worker": { "model": "cpa/gpt-6-luna-fast", "reasoning": "low" } },
    "[native]": { "categories": { "quick": { "models": ["worker", "cpa/claude-haiku-5-5",] } } },
  }`);
  const batch = (...ids) => p.swarm("batch", ...ids.flatMap(id => ["--unit", id]));
  assert.equal(batch("a").code, 2);
  assert.equal(p.swarm("start").code, 0);
  const first = batch("a", "b");
  assert.equal(first.code, 0, first.err.join("\n"));
  const { tasks, run_in_background } = JSON.parse(first.out.join("\n"));
  assert.equal(run_in_background, true);
  assert.deepEqual(tasks.map(task => task.category), ["quick", "quick"]);
  assert.equal(tasks.some(task => "model" in task || "subagent_type" in task), false);
  assert.match(tasks[1].prompt, /src\/b\.txt/);
  assert.deepEqual(JSON.parse(batch("b").out.join("\n")).tasks, [tasks[1]]);
  for (const ids of [[], ["a", "a"], ["a", "c"], ["missing"]]) assert.notEqual(batch(...ids).code, 0);
  p.put(PLAN, JSON.stringify(plan([unit("a", { steps: ["new work"] })])));
  assert.equal(batch("a").code, 1);
});

test("a high-cost fallback, an unresolved alias or a missing quick chain stops a batch before dispatch", (t) => {
  const p = project(t, plan([unit("a")]));
  assert.equal(p.swarm("start").code, 0);
  for (const quick of [
    undefined, null,
    { models: [] }, { models: ["unknown"] }, { models: ["cpa/gpt-6-luna-fast", "cpa/gpt-6.3-astra"] },
    { models: ["small"] }, { model: "cpa/gpt-6-luna-fast", fallback_models: ["cpa/claude-opus-5-6"] },
    { models: ["cpa/claude-haiku-5-5"], model: "cpa/claude-opus-5-6" },
  ]) {
    writeFileSync(join(p.home, "omo.json"), JSON.stringify({ categories: { quick }, models: { small: "cpa/claude-opus-5-6" } }));
    const blocked = p.swarm("batch", "--unit", "a");
    assert.equal(blocked.code, 1);
    assert.deepEqual(blocked.out, []);
    assert.match(blocked.err.join("\n"), /quick/);
    assert.doesNotMatch(blocked.err.join("\n"), /\b(?:TypeError|ReferenceError):/);
  }
});

test("verify reruns checks, so a worker's false DONE, an unowned edit and a commit are all caught", (t) => {
  const p = project(t, plan([unit("a"), unit("b"), unit("c")]));
  p.put("user.txt", "the user's own change\n");
  p.swarm("start");
  p.put("src/a.txt", "ok\n");
  p.put("src/b.txt", "almost\n");
  assert.deepEqual(p.swarm("verify", "--unit", "a"), { code: 0, out: ["ok a: check exited 0"], err: [] });
  p.put("stray.txt", "x\n");
  const wave = p.swarm("verify");
  assert.equal(wave.code, 1);
  assert.deepEqual(wave.err, ["tree: stray.txt changed but no unit owns it", "b: check failed: no output", "c: none of its files changed"]);
  p.git("commit", "-q", "--allow-empty", "-m", "worker commit");
  assert.equal(p.swarm("verify", "--unit", "a").err[0], "tree: HEAD moved since start; a worker may have committed");
});

test("weakening a check after the start does not turn a wrong result into a pass", (t) => {
  const p = project(t, plan([unit("a")]));
  p.swarm("start");
  p.put("src/a.txt", "wrong\n");
  assert.equal(p.swarm("verify").code, 1);
  p.put(PLAN, JSON.stringify(plan([unit("a", { check: "echo ran | tee marker | grep -q ran" })], { finalCheck: "test -s src/a.txt" })));
  const { code, err } = p.swarm("verify");
  assert.equal(code, 1);
  assert.match(err[0], /^plan: changed since start/);
  assert.equal(existsSync(join(p.root, "marker")), false);
});

test("a plan kept at the project root does not report its own records", (t) => {
  const p = project(t, plan([unit("a")]));
  p.put("plan.json", JSON.stringify(plan([unit("a")])));
  assert.equal(p.run(["start", "plan.json"]).code, 0);
  p.put("src/a.txt", "ok\n");
  const done = p.run(["verify", "plan.json"]);
  assert.equal(done.code, 0, done.err.join("\n"));
});

test("the final check covers what no unit check sees", (t) => {
  const p = project(t, plan([unit("a", { check: "test -s src/a.txt" }), unit("b")]));
  p.swarm("start");
  p.put("src/a.txt", "okay\n");
  p.put("src/b.txt", "ok\n");
  assert.match(p.swarm("verify").err.join("\n"), /^final: check failed/);
  p.put("src/a.txt", "ok\n");
  assert.deepEqual(p.swarm("verify").out.at(-1), "ok final: check exited 0");
});

test("a brief carries the decisions, ownership and check a cold worker needs", (t) => {
  const p = project(t, plan([unit("a", { read: ["README.md"] })]));
  const text = p.swarm("brief", "a").out.join("\n").replaceAll("\\", "/");
  for (const part of ["TASK: make a", `Project root, not necessarily your current folder: ${realpathSync(p.root).replaceAll("\\", "/")}`, "- the word is ok", "Write only: src/a.txt", "Read first: README.md", "1. write ok to src/a.txt", "Check, run from the project root: grep -qx ok src/a.txt", "Do not commit"]) assert.ok(text.includes(part), part);
  assert.equal(p.swarm("brief", "zzz").code, 2);
});

function solved(t, extra = {}) {
  const p = project(t, plan([unit("a", extra)]));
  assert.equal(p.swarm("start").code, 0);
  p.put("src/a.txt", "ok\n");
  return p;
}

test("only a full verify writes a receipt, and only an explicit accept accepts it", (t) => {
  const p = solved(t, { check: "echo sk-secret-output; grep -qx ok src/a.txt" });
  assert.equal(p.swarm("verify", "--unit", "a").code, 0);
  assert.equal(p.status().state, "started");
  assert.equal(p.swarm("accept").code, 1);
  assert.equal(p.swarm("verify").code, 0);
  const verified = p.status();
  assert.equal(verified.state, "verified");
  const { record } = verified;
  assert.equal(record.verdict, "passed");
  assert.deepEqual(record.checks, [{ id: "a", exit: 0, outcome: "passed" }, { id: "final", exit: 0, outcome: "passed" }]);
  assert.deepEqual(record.result.delta.map((entry) => entry.path), ["src/a.txt"]);
  for (const digest of [record.plan.sha256, record.input.digest, record.result.digest, record.verifier.sha256]) assert.match(digest, /^[0-9a-f]{64}$/);
  assert.match(record.input.head, /^[0-9a-f]{40,64}$/);
  assert.doesNotMatch(readFileSync(verified.receipt, "utf8"), /sk-secret|grep|make a|the word is ok/);
  assert.ok(!realpathSync(verified.receipt).startsWith(realpathSync(p.root)));
  assert.equal(p.swarm("accept").code, 0);
  assert.equal(p.status().state, "accepted");
  assert.equal(p.swarm("accept", "--unit", "a").code, 2);
});

test("a wrong result or an unowned file leaves a failed receipt that cannot be accepted", (t) => {
  const p = solved(t);
  p.put("src/a.txt", "almost\n");
  assert.equal(p.swarm("verify").code, 1);
  assert.equal(p.status().state, "failed");
  assert.deepEqual(p.status().record.checks, [{ id: "a", exit: 1, outcome: "failed" }, { id: "final", exit: null, outcome: "skipped" }]);
  assert.equal(p.swarm("accept").code, 1);
  p.put("src/a.txt", "ok\n");
  p.put("stray.txt", "x\n");
  assert.equal(p.swarm("verify").code, 1);
  assert.deepEqual(p.status().record.problems, ["unowned:stray.txt"]);
  assert.equal(p.swarm("accept").code, 1);
});

for (const [name, change] of [
  ["new content", (p) => p.put("src/a.txt", "ok\nok\n")],
  ["an untracked file", (p) => p.put("extra.txt", "x\n")],
  ["a tracked edit", (p) => p.put("README.md", "changed\n")],
  ["staging", (p) => p.git("add", "src/a.txt")],
  ["a commit", (p) => p.git("commit", "-q", "--allow-empty", "-m", "later")],
  ["an edited plan", (p) => p.put(PLAN, JSON.stringify(plan([unit("a", { check: "test -s src/a.txt" })])))],
  ...(process.platform === "win32" ? [] : [
    ["a mode change", (p) => chmodSync(join(p.root, "src/a.txt"), 0o755)],
    ["a retargeted symlink", (p) => { unlinkSync(join(p.root, "link")); symlinkSync("elsewhere", join(p.root, "link")); }],
  ]),
]) test(`accepted evidence goes stale after ${name}`, (t) => {
  const p = project(t, plan([unit("a")]));
  if (process.platform !== "win32") symlinkSync("README.md", join(p.root, "link"));
  p.git("config", "core.fileMode", "false");
  assert.equal(p.swarm("start").code, 0);
  p.put("src/a.txt", "ok\n");
  assert.equal(p.swarm("verify").code, 0);
  assert.equal(p.swarm("accept").code, 0);
  change(p);
  assert.equal(p.status().state, "stale");
  assert.equal(p.swarm("accept").code, 1);
});

test("a failed rerun replaces an acceptance, and undoing the damage does not restore it", (t) => {
  const p = solved(t);
  assert.equal(p.swarm("verify").code, 0);
  assert.equal(p.swarm("accept").code, 0);
  p.put("src/a.txt", "wrong\n");
  assert.equal(p.swarm("verify").code, 1);
  p.put("src/a.txt", "ok\n");
  assert.equal(p.status().state, "failed");
  assert.equal(p.swarm("accept").code, 1);
});

test("a failed --unit rerun revokes an acceptance of the same tree", (t) => {
  const p = solved(t, { check: "test ! -e .omo/flaky && grep -qx ok src/a.txt" });
  assert.equal(p.swarm("verify").code, 0);
  assert.equal(p.swarm("accept").code, 0);
  p.put(".omo/flaky", "");
  assert.equal(p.swarm("verify", "--unit", "a").code, 1);
  assert.equal(p.status().state, "revoked");
  assert.equal(p.swarm("accept").code, 1);
});

for (const [name, check] of [
  ["adds a file", "grep -qx ok src/a.txt && echo x > generated.txt"],
  ["rewrites its own input", "grep -qx ok src/a.txt && echo ok >> src/a.txt"],
]) test(`a check that ${name} fails verification`, (t) => {
  const p = solved(t, { check });
  assert.match(p.swarm("verify", "--unit", "a").err.join("\n"), /a check changed the tree/);
  rmSync(join(p.root, "generated.txt"), { force: true });
  p.put("src/a.txt", "ok\n");
  const full = p.swarm("verify");
  assert.equal(full.code, 1);
  assert.match(full.err.join("\n"), /a check changed the tree/);
  assert.equal(p.status().state, "failed");
  assert.equal(p.swarm("accept").code, 1);
});

test("a missing verifier is inconclusive, not a pass", (t) => {
  const p = solved(t, { check: "./no-such-verifier" });
  assert.equal(p.swarm("verify").code, 1);
  assert.equal(p.status().state, "inconclusive");
  assert.equal(p.status().record.checks[0].exit, 127);
  assert.equal(p.swarm("accept").code, 1);
});

test("a receipt from a different swarm script is stale", (t) => {
  const p = solved(t);
  copyFileSync(join(dirname(script), "quick.mjs"), join(p.home, "quick.mjs"));
  writeFileSync(join(p.home, "swarm.mjs"), `${readFileSync(script, "utf8")}\n// older\n`);
  assert.equal(p.run(["verify", PLAN], { entry: join(p.home, "swarm.mjs") }).code, 0);
  assert.equal(p.status().state, "stale");
  assert.equal(p.swarm("accept").code, 1);
});

test("a verify that dies half way leaves no acceptance behind", { skip: process.platform === "win32" }, (t) => {
  const p = solved(t, { check: "if test -e .omo/die; then kill -9 $PPID; fi; grep -qx ok src/a.txt" });
  assert.equal(p.swarm("verify").code, 0);
  assert.equal(p.swarm("accept").code, 0);
  p.put(".omo/die", "");
  assert.equal(p.swarm("verify").code, null);
  assert.equal(p.status().state, "running");
  assert.equal(p.swarm("accept").code, 1);
});

test("records a worker plants beside the plan are never trusted", (t) => {
  const p = solved(t);
  p.put(".omo/swarm/demo/receipt.json", JSON.stringify({ verdict: "passed" }));
  assert.equal(p.status().state, "started");
  assert.equal(p.swarm("accept").code, 1);
  const other = project(t, plan([unit("a")]));
  other.put(".omo/swarm/demo/start.json", JSON.stringify({ plan: "forged" }));
  for (const command of ["start", "verify", "accept", "status"]) assert.equal(other.swarm(command).code, 2, command);
});

test("state inside the work tree is refused, except in a bare checkout that contains its own home", (t) => {
  const p = project(t, plan([unit("a")]));
  const omoHome = join(p.root, ".omo");
  assert.equal(p.run(["start", PLAN], { omoHome }).code, 2);
  assert.equal(existsSync(join(omoHome, "swarm-receipts")), false);
  const bare = ["--git-dir", ".git", "--work-tree", "."];
  const at = (command) => p.run([command, PLAN, ...bare], { omoHome: join(p.root, "home") });
  assert.equal(at("start").code, 0);
  p.put("src/a.txt", "ok\n");
  for (const command of ["verify", "accept", "status"]) assert.equal(at(command).code, 0, command);
});
