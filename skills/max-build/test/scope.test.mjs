import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/scope.mjs", import.meta.url));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
// The user's global git config (hooks, signing, excludes) must not change what these repos look like.
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };

function repo(t) {
  const root = mkdtempSync(join(tmpdir(), "max-build-scope-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  const put = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const scope = (...args) => {
    const r = spawnSync(process.execPath, [script, ...args], { cwd: root, env, encoding: "utf8", timeout: 10000 });
    assert.equal(r.error, undefined);
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim().split("\n").filter(Boolean) };
  };
  const state = () => JSON.parse(readFileSync(join(root, ".omo/max-build/s/scope.json"), "utf8"));
  git("init", "-q", "-b", "main");
  put("src/a.js", "a\n");
  put("docs/x.md", "x\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return { root, git, put, scope, state };
}

test("an edit inside the scope paths passes and the frozen contract cannot be re-initialised", (t) => {
  const r = repo(t);
  assert.equal(r.scope("init", "--slug", "s", "--order", "fix a", "--path", "src/**").code, 0);
  assert.deepEqual(r.state(), { orders: [{ id: "O1", text: "fix a" }], paths: ["src/**"], amendments: [], baseline: {}, git: r.state().git, head: r.state().head });
  r.put("src/a.js", "changed\n");
  r.put("src/new/b.js", "b\n");
  assert.deepEqual(r.scope("check", "--slug", "s"), { code: 0, out: "scope ok: 2 files, 1 orders", err: [] });
  const again = r.scope("init", "--slug", "s", "--order", "other", "--path", "**");
  assert.equal(again.code, 2);
  assert.deepEqual(r.state().paths, ["src/**"]);
});

test("a single star stays inside one directory while a double star crosses them", (t) => {
  const r = repo(t);
  r.scope("init", "--slug", "s", "--order", "o", "--path", "src/*.js", "--path", "lib/**", "--path", "README.md", "--path", "test/**/*.t.js");
  r.put("src/a.js", "changed\n");
  r.put("lib/deep/x/y.ts", "y\n");
  r.put("README.md", "r\n");
  r.put("test/top.t.js", "t\n");
  r.put("test/a/b/deep.t.js", "t\n");
  assert.equal(r.scope("check", "--slug", "s").out, "scope ok: 5 files, 1 orders");
  r.put("src/sub/c.js", "c\n");
  assert.deepEqual(r.scope("check", "--slug", "s"), { code: 1, out: "", err: ["out of scope: src/sub/c.js"] });
});

test("a new file outside the scope paths fails", (t) => {
  const r = repo(t);
  r.scope("init", "--slug", "s", "--order", "fix a", "--path", "src/**");
  r.put("src/a.js", "changed\n");
  r.put("docs/new.md", "n\n");
  assert.deepEqual(r.scope("check", "--slug", "s"), { code: 1, out: "", err: ["out of scope: docs/new.md"] });
});

test("files dirty before init count only once their content changes", (t) => {
  const r = repo(t);
  r.put("docs/x.md", "someone else's edit\n");
  r.put("notes.txt", "untracked\n");
  r.scope("init", "--slug", "s", "--order", "fix a", "--path", "src/**");
  assert.deepEqual(r.state().baseline, { "docs/x.md": sha256("someone else's edit\n"), "notes.txt": sha256("untracked\n") });
  assert.deepEqual(r.scope("check", "--slug", "s"), { code: 0, out: "scope ok: 0 files, 1 orders", err: [] });
  r.put("docs/x.md", "my edit\n");
  assert.deepEqual(r.scope("check", "--slug", "s").err, ["out of scope: docs/x.md"]);
  r.put("docs/x.md", "someone else's edit\n");
  assert.equal(r.scope("check", "--slug", "s").code, 0);
  rmSync(join(r.root, "notes.txt"));
  assert.deepEqual(r.scope("check", "--slug", "s").err, ["out of scope: notes.txt"]);
});

test("a change committed after init still counts", (t) => {
  const r = repo(t);
  r.scope("init", "--slug", "s", "--order", "fix a", "--path", "src/**");
  r.put("docs/x.md", "committed\n");
  r.git("commit", "-q", "-am", "sneak");
  assert.deepEqual(r.scope("check", "--slug", "s").err, ["out of scope: docs/x.md"]);
});

test("committing a change that was already dirty at init still counts", (t) => {
  const r = repo(t);
  r.put("docs/x.md", "someone else's edit\n");
  r.scope("init", "--slug", "s", "--order", "fix a", "--path", "src/**");
  r.git("commit", "-q", "-am", "sneak");
  assert.deepEqual(r.scope("check", "--slug", "s").err, ["out of scope: docs/x.md"]);
});

test("an amendment with a reason brings a path into scope", (t) => {
  const r = repo(t);
  r.scope("init", "--slug", "s", "--order", "fix a", "--path", "src/**");
  r.put("docs/new.md", "n\n");
  assert.equal(r.scope("check", "--slug", "s").code, 1);
  assert.equal(r.scope("amend", "--slug", "s", "--path", "docs/*.md", "--reason", "adjacent: docs cite src/a.js").code, 0);
  assert.deepEqual(r.state().amendments, [{ path: "docs/*.md", reason: "adjacent: docs cite src/a.js" }]);
  assert.deepEqual(r.scope("check", "--slug", "s"), { code: 0, out: "scope ok: 1 files, 1 orders", err: [] });
});

test("an amendment without a reason is rejected and changes nothing", (t) => {
  const r = repo(t);
  r.scope("init", "--slug", "s", "--order", "fix a", "--path", "src/**");
  r.put("docs/new.md", "n\n");
  assert.equal(r.scope("amend", "--slug", "s", "--path", "docs/**").code, 2);
  assert.equal(r.scope("amend", "--slug", "s", "--path", "docs/**", "--reason", "  ").code, 2);
  assert.deepEqual(r.state().amendments, []);
  assert.equal(r.scope("check", "--slug", "s").code, 1);
});

test("product handoff requires fresh operator checks and both outcomes of every journey", t => {
  const r = repo(t);
  const check = ["check", "--slug", "s", "--report", "report.md"];
  const run = () => r.scope(...check, "--runner", join(r.root, "verify.mjs"));
  const checks = ["setup", "configure", "operate", "deploy", "recover", "book:success", "book:failure", "cancel:success", "cancel:failure"];
  const verifier = (names, tail = "") => r.put("verify.mjs", `
    import { readFileSync, writeFileSync } from "node:fs";
    const input = JSON.parse(readFileSync(0, "utf8"));
    const ids = ${JSON.stringify(names)};
    console.log(JSON.stringify(ids.map(check => ({ check, result: "pass", evidence: "trace/" + check }))));
    ${tail}`);
  const report = "- O1: book VERIFIED\n- O2: cancel VERIFIED\n";
  const init = ["init", "--slug", "s", "--delivery", "product", "--path", "**", "--order", "book", "--order", "cancel"];
  assert.equal(r.scope(...init, "--journey", "book").code, 2);
  assert.equal(r.scope(...init, "--journey", "book", "--journey", "cancel").code, 0);
  r.put("report.md", report);
  assert.equal(r.scope(...check).code, 1);
  verifier(checks.slice(0, -1));
  assert.match(run().err.join("\n"), /missing cancel:failure/);
  verifier(checks.filter(key => key !== "configure"));
  assert.match(run().err.join("\n"), /missing configure/);
  verifier(checks, "process.exitCode = 1;");
  assert.equal(run().code, 1);
  verifier(checks, 'writeFileSync("src/a.js", "drift");');
  assert.match(run().err.join("\n"), /changed during/);
  verifier(checks, 'if (input.checks.length !== ids.length) process.exitCode = 1;');
  for (const verdict of ["UNKNOWN", "NOT VERIFIED", "BLOCKED — NOT VERIFIED"]) {
    r.put("report.md", report.replace("cancel VERIFIED", `cancel ${verdict}`));
    assert.equal(run().code, 1, verdict);
  }
  r.put("report.md", report);
  const result = run();
  assert.equal(result.code, 0, result.err.join("\n"));
  assert.match(result.out, /delivery ok: product \(9 checks\)/);
});

test("a feature keeps its regression and changed boundary without replaying unrelated setup", t => {
  const r = repo(t);
  assert.equal(r.scope("init", "--slug", "s", "--delivery", "feature", "--order", "download",
    "--journey", "export", "--require", "configure", "--path", "**").code, 0);
  r.put("report.md", "O1: download VERIFIED");
  const run = () => r.scope("check", "--slug", "s", "--report", "report.md", "--runner", join(r.root, "verify.mjs"));
  const cases = ["export:success", "export:failure", "regression"];
  const set = keys => r.put("verify.mjs", `console.log(JSON.stringify(${JSON.stringify(keys)}
    .map(check => ({check, result: "pass", evidence: "run/" + check}))));`);
  set(cases);
  assert.match(run().err.join("\n"), /missing configure/);
  set([...cases, "configure"]);
  assert.equal(run().code, 0);
  set(["export:success", "export:failure", "configure"]);
  assert.match(run().err.join("\n"), /missing regression/);
});

test("the report must answer every order once, in order", (t) => {
  const r = repo(t);
  r.scope("init", "--slug", "s", "--order", "one", "--order", "two", "--order", "three", "--path", "src/**");
  const check = (text) => {
    writeFileSync(join(r.root, ".omo/max-build/s/report.md"), text);
    const result = r.scope("check", "--slug", "s", "--report", ".omo/max-build/s/report.md");
    return result.code === 0 ? result.out : result.err;
  };
  assert.equal(check("Done.\n- O1: one -> done VERIFIED\n- O2: two -> blocked by quota BLOCKED\nO3: three -> untested UNKNOWN\n"), "scope ok: 0 files, 3 orders");
  assert.deepEqual(check("- O1: one VERIFIED\n- O3: three VERIFIED\n"), ["report: O2 missing"]);
  assert.deepEqual(check("- O1: one VERIFIED\n- O2: two VERIFIED\n- O1: again VERIFIED\n- O3: three VERIFIED\n"), ["report: O1 repeated"]);
  assert.deepEqual(check("- O2: two VERIFIED\n- O1: one VERIFIED\n- O3: three VERIFIED\n"), ["report: O1 out of order"]);
  assert.deepEqual(check("- O1: one VERIFIED\n- O2: two VERIFIED\n- O3: three VERIFIED\n- O4: extra VERIFIED\n"), ["report: O4 is not an order"]);
  assert.deepEqual(check("- O1: one VERIFIED\n- O2: two -> done\n- O3: three -> verified INFERRED\n"), ["report: O2 has no VERIFIED, INFERRED, UNKNOWN or BLOCKED label"]);
  assert.deepEqual(check("- O1: one VERIFIED\n- O2: three -> done VERIFIED\n- O3: two -> done VERIFIED\n"), ['report: O2 does not quote its order ("two")', 'report: O3 does not quote its order ("three")']);
  assert.equal(check("- O1:  ONE  -> done VERIFIED\n- O2: Two VERIFIED\n- O3: three VERIFIED\n"), "scope ok: 0 files, 3 orders");
});

test("a long order is matched by its opening words", (t) => {
  const r = repo(t);
  const order = "rewrite the export pipeline so that every CSV and JSON file streams instead of buffering in memory";
  r.scope("init", "--slug", "s", "--order", order, "--path", "src/**");
  writeFileSync(join(r.root, ".omo/max-build/s/report.md"), "- O1: Rewrite the export pipeline so that every CSV -> streams VERIFIED\n");
  assert.equal(r.scope("check", "--slug", "s", "--report", ".omo/max-build/s/report.md").out, "scope ok: 0 files, 1 orders");
});
