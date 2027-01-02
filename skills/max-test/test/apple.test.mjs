import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { matrix, testCounts, options } from "../scripts/apple.mjs";

const phone = { productFamily: "iPhone", identifier: "phone" };
const pad = { productFamily: "iPad", identifier: "pad" };
function runtime(version, ...supportedDeviceTypes) {
  return { version, identifier: `com.apple.CoreSimulator.SimRuntime.iOS-${version}`, isAvailable: true, supportedDeviceTypes };
}

function simulator(runtimes) {
  const live = new Set(["personal"]);
  const created = [];
  function simctl(action, name, type, os) {
    if (action === "list") return JSON.stringify({ runtimes });
    if (action === "create") {
      created.push([type, os]);
      const id = `00000000-0000-4000-8000-00000000000${created.length}`;
      live.add(id);
      return id;
    }
    assert.ok(live.has(name) && name !== "personal");
    if (action === "delete") live.delete(name);
  }
  return { simctl, live, created };
}

test("a failing phone does not hide tablet results or leave devices behind", async () => {
  const { simctl, live, created } = simulator([
    runtime("17.9", phone, pad), runtime("17.10", phone),
    { ...runtime("18.0", pad), isAvailable: false },
  ]);
  const seen = [];
  const results = await matrix(options(["--scheme", "Demo"]).targets, async ({ family, udid }) => {
    seen.push(family);
    if (family !== "mac") assert.ok(live.has(udid));
    if (family === "iPhone") throw new Error("test failed");
    return { passed: 1 };
  }, simctl);
  assert.deepEqual(seen, ["mac", "iPhone", "iPad"]);
  assert.deepEqual(created, [["phone", runtime("17.10").identifier], ["pad", runtime("17.9").identifier]]);
  assert.deepEqual(results.map(row => row.ok), [true, false, true]);
  assert.match(results[1].error, /test failed/);
  assert.deepEqual([...live], ["personal"]);
});

test("no mobile runtime is not a desktop pass", async () => {
  const seen = [];
  const results = await matrix(["mac", "iPad"], ({ family }) => seen.push(family), simulator([]).simctl);
  assert.deepEqual(seen, ["mac"]);
  assert.match(results[1].error, /iPad/);
  assert.equal(results[1].ok, false);
});

test("delete errors preserve the test failure and do not hide later destinations", async () => {
  const { simctl } = simulator([runtime("18", phone, pad)]);
  const printed = [];
  const results = await matrix(["iPhone", "iPad"], ({ family }) => {
    if (family === "iPhone") throw new Error("broken checkout");
    return { passed: 1 };
  }, (action, id, ...args) => {
    if (action === "delete" && id.endsWith("1")) throw new Error("device busy");
    return simctl(action, id, ...args);
  }, undefined, row => printed.push(row));
  assert.deepEqual(printed, results);
  assert.deepEqual(results.map(row => row.ok), [false, true]);
  assert.match(results[0].error, /broken checkout/);
  assert.match(results[0].cleanupError, /device busy/);
  assert.ok(results[0].udid);
});

test("cancellation cleans only the owned device and stops dispatch", async () => {
  const { simctl, live, created } = simulator([runtime("18", phone, pad)]);
  const stop = new AbortController();
  await assert.rejects(matrix(["iPhone", "iPad"], () => stop.abort(), simctl, stop.signal), /abort/i);
  assert.equal(created.length, 1);
  assert.deepEqual([...live], ["personal"]);
});

test("cancel before acquire never dispatches a simulator", async () => {
  const { simctl, created } = simulator([runtime("18", phone)]);
  await assert.rejects(matrix(["iPhone"], assert.fail, simctl, AbortSignal.abort()), /abort/i);
  assert.deepEqual(created, []);
});

test("a later interruption cannot lose the completed Mac result", async () => {
  const stop = new AbortController();
  const printed = [];
  const { simctl } = simulator([runtime("18", phone)]);
  await assert.rejects(matrix(["mac", "iPhone"], ({ family }) => {
    if (family === "iPhone") {
      stop.abort();
      stop.signal.throwIfAborted();
    }
    return { passed: 2 };
  }, simctl, stop.signal, row => printed.push(row)), /abort/i);
  assert.deepEqual(printed[0], { family: "mac", ok: true, evidence: { passed: 2 } });
});

test("a successful build with skipped or failing tests cannot prove coverage", () => {
  const summary = { result: "Passed", passedTests: 1, failedTests: 0, skippedTests: 0 };
  assert.equal(testCounts(summary).passed, 1);
  for (const change of [{ passedTests: 0, skippedTests: 1 }, { result: "Failed" }, { failedTests: 1 }]) {
    assert.throws(() => testCounts({ ...summary, ...change }));
  }
});

test("invalid Safari input fails before launching tools; Mac-only is selectable", () => {
  const script = fileURLToPath(new URL("../scripts/apple.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "--url", "file:///bad", "--expect", "text"], { encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /http/i);
  assert.throws(() => options(["--url", "https://example.org"]));
  assert.throws(() => options(["--scheme", "Demo", "--targets", "mac,unknown"]));
  assert.deepEqual(options(["--scheme", "Demo", "--targets", "mac"]).targets, ["mac"]);
});
