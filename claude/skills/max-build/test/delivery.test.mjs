import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../scripts/delivery.mjs", import.meta.url));
const prepare = ["prepare", "shop/prod", "build-42"];
const observe = ["observe", "shop/prod", "build-42", "rollout-3", "300"];
/** @param {string[]} names */
const rows = (names) => names.map(check => ({
  check, target: "shop/prod", artifact: "build-42", result: "pass", evidence: `run-77/${check}`,
}));
const ready = rows(["environment", "tests", "journey", "recovery"]);
const live = rows(["version", "smoke", "health"]).map(row => ({
  ...row, operation: "rollout-3", ...(row.check === "health" ? { seconds: 300, samples: 40 } : {}),
}));

/** @param {string[]} args @param {unknown} data */
function run(args, data) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    input: typeof data === "string" ? data : JSON.stringify(data), encoding: "utf8", timeout: 5000,
  });
  assert.ifError(result.error);
  return result;
}

test("preparation cannot stand in for observation or omit a required budget", () => {
  for (const [args, data] of /** @type {const} */ ([[prepare, ready], [observe, live]])) {
    const result = run(args, data);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /records complete/);
    assert.equal(result.stderr, "");
  }
  assert.match(run(observe, ready).stderr, /missing smoke/);
  assert.match(run([...prepare, "performance"], ready).stderr, /missing performance/);
  assert.equal(run([...prepare, "performance"], [...ready, ...rows(["performance"])]).status, 0);
});

test("reject stale, conflicting, failed and unsubstantiated observations", () => {
  for (const [change, reason] of /** @type {const} */ ([
    [{ target: "shop/staging" }, /target/], [{ artifact: "build-41" }, /artifact/],
    [{ operation: "rollout-2" }, /operation/], [{ result: "unknown" }, /result/],
    [{ evidence: " " }, /evidence/], [{ check: "smoke" }, /duplicate/],
  ])) {
    const result = run(observe, [{ ...live[0], ...change }, ...live.slice(1)]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, reason);
  }
  assert.match(run(prepare, [...ready, { ...ready[0], check: "privacy", result: "fail" }]).stderr, /result/);
});

test("only planned checks and a populated full window count", () => {
  assert.match(run(prepare, [...ready, ...rows(["approved"])]).stderr, /unplanned/);
  for (const change of [{ seconds: 299 }, { samples: 0 }, { seconds: "300" }, { samples: null }]) {
    const result = run(observe, [...live.slice(0, 2), { ...live[2], ...change }]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /window/);
  }
  assert.equal(run([...observe.slice(0, 4), "0"], live).status, 2);
});

test("bad input fails without echoing the supplied document", () => {
  for (const input of ["", "{private", "{}", "[null]"]) {
    const result = run(prepare, input);
    assert.equal(result.status, 2);
    assert.doesNotMatch(result.stderr, /private/);
  }
  assert.equal(run(observe.slice(0, 3), live).status, 2);
  assert.equal(run(["--help"], "").status, 0);
});
