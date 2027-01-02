import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { env, repo, script } from "./harness-project.mjs";

const source = (value) => `export const price = () => ${value};\n`;
/** A node:test file that leaves one line in .git/ran each time it really runs. */
const suite = (name, body, imports = "") => `import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { test } from "node:test";
${imports}
test("${name}", async () => { appendFileSync(process.env.RAN, "${name}\\n"); ${body} });
`;
const project = (t, files) => {
  const r = repo(t, files);
  const log = join(r.root, ".git", "ran");
  env.RAN = log;
  return { ...r, ran: () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
};
const shop = {
  "src/price.js": source(1), "src/name.js": 'export const name = () => "a";\n',
  "test/price.test.js": suite("price", "assert.ok(price() < 10);", 'import { price } from "../src/price.js";'),
  "test/name.test.js": suite("name", 'assert.equal(name(), "a");', 'import { name } from "../src/name.js";'),
  "package.json": '{"type":"module"}\n',
};

test("each variation needs its own matching response before finish can propose more", t => {
  const r = project(t, shop);
  const tap = { context: "online", behavior: "tap buy", expected: "one order" };
  const retry = { context: "offline", behavior: "retry", expected: "draft retained" };
  const cases = (...items) => items.flatMap(item => ["--variation", JSON.stringify(item)]);
  const start = r.harness("start", "checkout", "--json", ...cases(tap, retry));
  assert.equal(start.code, 0, start.err.join("\n"));
  assert.deepEqual(JSON.parse(start.out[0]).variations, [tap, retry]);
  assert.equal(r.harness("start", "checkout", ...cases({ ...tap, behavior: " " })).code, 2);
  r.put("src/price.js", source(3));
  const finish = (...items) => r.harness("finish", "--json", "--observed", "price 3", "--suggest", "receipt", ...cases(...items));
  const blocked = finish(tap, { ...retry, observed: "draft lost" });
  assert.equal(blocked.code, 1);
  const report = JSON.parse(blocked.out[0]);
  assert.deepEqual(report.reasons, ["variation 1: missing observation", "variation 2: response differs from expected"]);
  assert.equal(report.proposal, undefined);
  assert.deepEqual(r.ran(), []);
  const passed = finish({ ...tap, observed: "one order" }, { ...retry, observed: "draft retained" });
  assert.equal(passed.code, 0, passed.out.join("\n"));
  assert.deepEqual(r.ran(), ["price"]);
});

test("only the tests a change reaches run, and one that passed on the same code does not run twice", (t) => {
  const r = project(t, shop);
  r.put("src/price.js", source(2));
  const first = r.harness("test");
  assert.equal(first.code, 0);
  assert.match(first.out[0], /^passed test\/price\.test\.js /);
  assert.deepEqual(r.ran(), ["price"]);
  assert.equal(r.harness("test").out[0], "reused test/price.test.js");
  assert.deepEqual(r.ran(), ["price"]);
  r.put("src/price.js", source(3));
  assert.match(r.harness("test").out[0], /^passed/);
  r.put("package.json", '{"type":"module","version":"2.0.0"}\n');
  assert.match(r.harness("test", "--path", "src/price.js").out[0], /^passed/);
  assert.deepEqual(r.ran(), ["price", "price", "price"]);
  assert.match(r.harness("test", "--rerun", "--path", "src/price.js").out[0], /^passed/);
});

test("a renamed test runs once at its new path even when the session reports both names", (t) => {
  const r = project(t, shop);
  const old = "test/price.test.js", moved = "test/total.test.js";
  renameSync(join(r.root, old), join(r.root, moved));
  assert.deepEqual(JSON.parse(r.harness("check", "--json").out[0]).tests.run, [moved]);
  const run = r.harness("test", "--json", `--path=${old}`, `--path=${moved}`);
  assert.equal(run.code, 0, run.err.join("\n"));
  const { results, unreached } = JSON.parse(run.out[0]);
  assert.deepEqual(results.map(({ path, status }) => [path, status]), [[moved, "passed"]]);
  assert.deepEqual(unreached, []);
  assert.deepEqual(r.ran(), ["price"]);

  r.put(old, "export const custom = 1;\n");
  const unknown = r.harness("test", "--json", `--path=${old}`);
  assert.equal(JSON.parse(unknown.out[0]).results[0].status, "no-runner");
});

test("deleting an imported test still selects and fails the surviving suite", (t) => {
  const r = project(t, { ...shop, "test/all.spec.js": suite("all", "", 'import "./price.test.js";') });
  rmSync(join(r.root, "test/price.test.js"));
  const check = r.harness("check", "--json");
  assert.equal(check.code, 1);
  assert.deepEqual(JSON.parse(check.out[0]).tests.run, ["test/all.spec.js"]);
  const run = r.harness("test", "--json", "--path=test/price.test.js");
  assert.equal(run.code, 1);
  assert.deepEqual(JSON.parse(run.out[0]).results.map(({ path, status }) => [path, status]), [["test/all.spec.js", "failed"]]);
});

test("a failing test shows its assertion, exits 1 and is never remembered as passed", (t) => {
  const r = project(t, shop);
  r.put("src/price.js", source(99));
  for (let i = 0; i < 2; i++) {
    const run = r.harness("test");
    assert.equal(run.code, 1);
    assert.match(run.out[0], /^failed test\/price\.test\.js/);
    assert.match(run.err.join("\n"), /price\(\) < 10/);
  }
  assert.deepEqual(r.ran(), ["price", "price"]);
  assert.ok(r.harness("check").out.includes("tests to run: test/price.test.js"));
  r.put("src/price.js", source(2));
  assert.equal(r.harness("test").code, 0);
  assert.ok(r.harness("check").out.includes("tests that passed on this code: test/price.test.js"));
});

test("a test that lists a folder runs every time, because its imports do not show what it read", (t) => {
  const r = project(t, { ...shop, "test/price.test.js": suite("price", 'assert.ok(readdirSync("data").length);', 'import { readdirSync } from "node:fs";\nimport "../src/price.js";'), "data/a.txt": "a\n" });
  r.put("src/price.js", source(2));
  assert.equal(r.harness("test").code, 0);
  assert.equal(r.harness("test").code, 0);
  assert.deepEqual(r.ran(), ["price", "price"]);
});

test("a test that hangs is stopped with everything it started, and counts as unfinished", { timeout: 60_000 }, async (t) => {
  const server = createServer((socket) => socket.on("error", (error) => assert.equal(error.code, "ECONNRESET"))).listen(0, "127.0.0.1");
  const sockets = new Set();
  server.on("connection", (socket) => sockets.add(socket));
  t.after(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  await once(server, "listening");
  const gone = new Promise((done) => server.once("connection", (socket) => socket.resume().once("close", done)));
  const holds = `require("node:net").connect(${server.address().port}, "127.0.0.1", () => require("node:fs").appendFileSync(process.env.RAN, process.pid + "\\n"))`;
  const r = project(t, { ...shop, "test/price.test.js": suite("price", `const child = spawn(process.execPath, ["-e", ${JSON.stringify(holds)}]); await new Promise(() => child.on("exit", () => {}));`, 'import { spawn } from "node:child_process";\nimport "../src/price.js";') });
  r.put("src/price.js", source(2));
  const run = r.harness("test", "--timeout", "3");
  assert.equal(run.code, 1);
  assert.match(run.out[0], /^unfinished test\/price\.test\.js/);
  assert.ok(Number(r.ran()[1]) > 0);
  await gone;
  assert.match(r.harness("test", "--timeout", "1").out[0], /^unfinished/);
});

for (const signal of ["SIGHUP", "SIGKILL"]) test(`a hanging test does not outlive a run that ended by ${signal}`, { skip: process.platform === "win32" && "Windows has no process groups or signals" }, async (t) => {
  const r = project(t, { ...shop, "test/price.test.js": suite("price", 'const held = connect(Number(process.env.HELD)); held.write(String(process.pid)); await new Promise(() => held.on("close", () => {}));', 'import { connect } from "node:net";\nimport "../src/price.js";') });
  r.put("src/price.js", source(2));
  const server = createServer().listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const connected = once(server, "connection");
  const run = spawn(process.execPath, [script, "test", "--timeout", "60"], { cwd: r.root, env: { ...env, HELD: String(server.address().port) }, stdio: "ignore" });
  const [held] = await connected;
  held.on("error", (error) => assert.equal(error.code, "ECONNRESET"));
  const [pid] = await once(held, "data");
  t.after(() => { try { process.kill(Number(pid), "SIGKILL"); } catch (error) { assert.equal(error.code, "ESRCH"); } });
  const gone = once(held, "close", { signal: AbortSignal.timeout(10_000) });
  run.kill(signal);
  await gone;
});

test("another worktree of the repository reuses a pass on identical code", (t) => {
  const r = project(t, shop);
  r.put("src/price.js", source(2));
  r.commit("two");
  assert.match(r.harness("test", "--path", "src/price.js").out[0], /^passed/);
  r.git("worktree", "add", "-q", join(r.root, ".git", "other"), "HEAD");
  assert.equal(r.harness("test", "--path", "src/price.js", "--project", join(r.root, ".git", "other")).out[0], "reused test/price.test.js");
});

test("a failure that only happens beside other tests is confirmed alone and named, a real one still fails", (t) => {
  const once = 'const mark = process.env.RAN + ".once"; if (!existsSync(mark)) { writeFileSync(mark, ""); assert.fail("busy"); }';
  const r = project(t, { ...shop, "test/price.test.js": suite("price", once, 'import { existsSync, writeFileSync } from "node:fs";\nimport "../src/price.js";') });
  r.put("src/price.js", source(2));
  r.put("src/name.js", 'export const name = () => "b";\n');
  const run = r.harness("test");
  assert.equal(run.code, 1);
  assert.match(run.out[0], /^failed test\/name\.test\.js/);
  assert.match(run.out[1], /^passed test\/price\.test\.js .* alone, after failing beside other tests$/);
});

test("a changed root document selects the test that names it", (t) => {
  const r = project(t, { ...shop, "test/name.test.js": suite("name", 'assert.ok("README.md");') });
  r.put("README.md", "# changed\n");
  assert.match(r.harness("test").out[0], /^passed test\/name\.test\.js/);
});

test("a failing rerun takes back the earlier pass on the same code", (t) => {
  const r = project(t, { ...shop, "test/price.test.js": suite("price", 'assert.ok(!existsSync(".git/broken"));', 'import { existsSync } from "node:fs";\nimport "../src/price.js";') });
  r.put("src/price.js", source(2));
  assert.equal(r.harness("test").code, 0);
  r.put(".git/broken", "");
  assert.equal(r.harness("test", "--rerun").code, 1);
  assert.match(r.harness("test").out[0], /^failed/);
});

test("a pass is not recorded for code that changed while the test ran", (t) => {
  const r = project(t, { ...shop, "test/price.test.js": suite("price", 'writeFileSync("src/price.js", readFileSync("src/price.js", "utf8").replace("99", "1")); const { price } = await import("../src/price.js"); assert.ok(price() < 10);', 'import { readFileSync, writeFileSync } from "node:fs";') });
  r.put("src/price.js", source(99));
  assert.match(r.harness("test").out[0], /^passed/);
  r.put("src/price.js", source(99));
  assert.match(r.harness("test").out[0], /^passed/);
  assert.deepEqual(r.ran(), ["price", "price"]);
});

test("a failure whose confirmation runs out of time still takes back the earlier pass", (t) => {
  const r = project(t, { ...shop, "test/price.test.js": suite("price", 'if (existsSync(".git/once")) await once(createServer().listen(0), "close"); if (existsSync(".git/bad")) { writeFileSync(".git/once", ""); assert.fail("bad"); }', 'import { once } from "node:events";\nimport { existsSync, writeFileSync } from "node:fs";\nimport { createServer } from "node:net";\nimport "../src/price.js";') });
  r.put("src/price.js", source(2));
  r.put("src/name.js", 'export const name = () => "a"; \n');
  assert.equal(r.harness("test").code, 0);
  r.put(".git/bad", "");
  assert.match(r.harness("test", "--rerun", "--timeout", "3").out[1], /^unfinished test\/price/);
  rmSync(join(r.root, ".git/bad"));
  rmSync(join(r.root, ".git/once"));
  assert.match(r.harness("test").out[1], /^passed test\/price/);
});

test("a test that gets node:test from a helper is run", (t) => {
  const r = project(t, { ...shop, "test/kit.js": 'export { test } from "node:test";\n', "test/price.test.js": 'import { test } from "./kit.js";\nimport { price } from "../src/price.js";\ntest("p", () => { if (price() > 9) throw new Error("dear"); });\n' });
  r.put("src/price.js", source(99));
  assert.match(r.harness("test").out[0], /^failed test\/price\.test\.js/);
});

for (const [how, code] of [["./data/tax.json", 'readFileSync("./data/tax.json")'], ["a path from the test's folder", 'readFileSync(new URL(import.meta.resolve("../data/tax.json")))'], ["a name joined at run time", 'readFileSync(["data", "tax.json"].join("/"))']])
  test(`a pass is not reused after a data file changed that is named by ${how}`, (t) => {
    const r = project(t, { ...shop, "data/tax.json": "{}\n", "test/price.test.js": suite("price", `assert.equal(String(${code}), "{}\\n");`, 'import { readFileSync } from "node:fs";\nimport "../src/price.js";') });
    r.put("src/price.js", source(2));
    assert.equal(r.harness("test").code, 0);
    r.put("data/tax.json", '{"rate":1}\n');
    assert.match(r.harness("test").out[0], /^failed test\/price\.test\.js/);
  });

test("a changed data file selects the test that names it", (t) => {
  const r = project(t, { ...shop, "data/tax.json": "{}\n", "test/name.test.js": suite("name", 'assert.ok("data/tax.json");') });
  r.put("data/tax.json", '{"rate":1}\n');
  assert.match(r.harness("test").out[0], /^passed test\/name\.test\.js/);
});

test("a map shows users, neighbours and tests, also for a file that does not exist yet", (t) => {
  const r = project(t, { ...shop, "src/cart.js": 'import { price } from "./price.js";\nexport const total = () => price();\n' });
  assert.deepEqual(r.harness("map", "src/price.js").out, ["src/price.js", "  exports: price", "  used by: src/cart.js", "  beside it: src/cart.js, src/name.js", "  tests: test/price.test.js"]);
  assert.deepEqual(r.harness("map", "src/total.js").out, ["src/total.js (new)", "  beside it: src/cart.js, src/name.js, src/price.js"]);
  assert.deepEqual(r.harness("map", "lib/new.js").out, ["lib/new.js (new)"]);
});

test("existing work is found by names, project terms in any language, and not by a word inside another word", (t) => {
  const r = project(t, { ...shop, "src/invoice-export.js": "export const exportInvoices = () => [];\n", "hooks/run.js": "export const start = 1;\n",
    ".harness.json": JSON.stringify({ terms: [{ said: ["훅"], ko: "훅", en: "hook", means: "runs on events", path: "hooks" }] }) });
  const find = (request) => r.harness("existing", request).out[0];
  assert.match(find("add exporting of invoices as CSV"), /^src\/invoice-export\.js \(exportInvoices\)/);
  assert.match(find("훅을 고쳐줘"), /^hooks\/run\.js/);
  assert.equal(find("retry the payment webhook"), "nothing here matches the request");
});

test("a new export that repeats another file's is named, one built on the other is not", (t) => {
  const r = project(t, { ...shop, "src/dates.js": "export const formatDate = () => 1;\n" });
  r.put("src/report.js", "export const formatDate = () => 2;\n");
  const repeated = () => r.harness("check").out.filter((line) => line.startsWith("repeated "));
  assert.match(repeated()[0], /^repeated src\/report\.js exports formatDate, which src\/dates\.js already does/);
  r.put("src/report.js", 'import { formatDate as plain } from "./dates.js";\nexport const formatDate = () => plain() + 1;\n');
  assert.deepEqual(repeated(), []);
});

test("a Korean label is a lead, not proof; only observed behavior without a delta needs clarification", t => {
  const r = project(t, {
    "src/preferences.jsx": 'export const Panel = () => <button onClick={save}>설정 내보내기</button>;\n',
    "src/menu.jsx": 'export const Menu = () => <button aria-label="Export invoices" />;\n',
  });
  const paths = query => JSON.parse(r.harness("existing", query, "--json").out[0]).map(item => item.path);
  assert.deepEqual(paths("내보내기 버튼 만들어줘"), ["src/preferences.jsx"]);
  assert.deepEqual(paths("add export invoices"), ["src/menu.jsx"]);
  assert.deepEqual(paths("버튼 추가"), []);
  const start = (...args) => {
    const run = r.harness("start", "설정 내보내기를 추가해줘", "--json", ...args);
    assert.equal(run.code, 0, run.err.join("\n"));
    return JSON.parse(run.out[0]);
  };
  const leads = start();
  assert.equal(leads.action, "verify");
  assert.deepEqual(leads.candidates.map(c => c.path), ["src/preferences.jsx"]);
  assert.equal(leads.question, undefined);
  const observed = ["--observed", "환경설정 → 설정 내보내기: JSON 저장"];
  const ask = start(...observed);
  assert.equal(ask.action, "clarify");
  assert.ok(ask.question.includes(observed[1]));
  assert.equal(start(...observed, "--gap", "CSV로도 저장").action, "extend");
  assert.equal(start("--gap", "클릭하면 오류").action, "investigate");
  const empty = r.harness("start", "테마 미리보기", "--json");
  assert.equal(JSON.parse(empty.out[0]).action, "inspect");
});

test("a working export is demonstrated before dispatch and a duplicate export control fails finish", async t => {
  const path = "src/export-invoices.js";
  const button = "<button onClick={exportInvoices}>Export invoices</button>";
  const feature = `export const exportInvoices = rows => JSON.stringify(rows.map(({ id }) => id));\n`;
  const r = project(t, { "package.json": '{"type":"module"}', [path]: `${feature}export const menu = '${button}';\n` });
  const start = (...args) => JSON.parse(r.harness("start", "add export invoices", "--json", ...args).out[0]);
  const discovery = start();
  assert.equal(discovery.action, "verify");
  assert.equal(discovery.candidates[0].path, path);
  const existing = await import(pathToFileURL(join(r.root, discovery.candidates[0].path)).href);
  const observed = existing.exportInvoices([{ id: 17 }, { id: 42 }]);
  assert.equal(observed, "[17,42]");
  assert.equal(start("--observed", observed).action, "clarify");
  assert.equal(r.git("status", "--porcelain"), "");
  r.put(path, `${feature}export const menu = '${button}${button}';\n`);
  const duplicate = r.harness("finish", "--json", "--observed", observed);
  assert.equal(duplicate.code, 1);
  assert.deepEqual(JSON.parse(duplicate.out[0]).controls, [{ path, label: "Export invoices", count: 2 }]);
});

test("finish rejects missing proof, failing tests and repeated controls; an extra is never run", t => {
  const r = project(t, shop);
  const finish = (...args) => {
    const run = r.harness("finish", "--json", ...args);
    return { code: run.code, ...JSON.parse(run.out[0]) };
  };
  const proof = ["--observed", "checkout shows 3"];
  assert.equal(finish(...proof).code, 1);
  r.put("src/price.js", source(15));
  assert.equal(finish(...proof).code, 1);
  assert.deepEqual(r.ran(), ["price"]);
  r.put("src/price.js", source(3));
  assert.equal(finish().code, 1);
  const extra = "node -e \"require('fs').writeFileSync('unexpected','')\"";
  const passed = finish(...proof, "--suggest", extra);
  assert.equal(passed.code, 0);
  assert.deepEqual(passed.proposal, { text: extra, requiresApproval: true });
  assert.equal(existsSync(join(r.root, "unexpected")), false);
  const button = '<button onClick={buy}>Buy</button>';
  r.put("src/price.js", source(3) + `export const ui = '${button}${button}';\n`);
  const duplicate = finish(...proof);
  assert.equal(duplicate.code, 1);
  assert.deepEqual(duplicate.controls, [{ path: "src/price.js", label: "Buy", count: 2 }]);
  r.put("src/price.js", source(3) + `export const ui = '${button}<button onClick={cancel}>Cancel</button>';\n`);
  assert.equal(finish(...proof).code, 0);
});
