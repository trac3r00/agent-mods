import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";

const script = join(import.meta.dirname, "../scripts/guardrails.mjs");
const run = (ledger) => spawnSync(process.execPath, [script, "-"], {
  input: typeof ledger === "string" ? ledger : JSON.stringify(ledger),
  encoding: "utf8",
});
const caught = { before: "caught", fixed: "pass", neighbor: "pass" };

test("overlapping checks cover an incident once and untested history stays in the denominator", () => {
  const result = run({
    bugs: ["lost", "retry", "empty", "slow"],
    replays: [
      { bug: "retry", check: "types", ...caught },
      { bug: "retry", check: "test", ...caught },
      { bug: "empty", check: "test", ...caught },
      { bug: "slow", check: "test", ...caught, before: "missed" },
    ],
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.covered, ["empty", "retry"]);
  assert.deepEqual(report.uncovered, ["lost", "slow"]);
  assert.deepEqual(report.unplayed, ["lost"]);
  assert.equal(report.total, 4);
  assert.equal(report.percent, 50);
  assert.deepEqual(report.checks, [
    { check: "test", caught: 2, unique: 1, blockedBy: [] },
    { check: "types", caught: 1, unique: 0, blockedBy: [] },
  ]);
});

test("a false alarm disqualifies the whole check but not another check on the same bug", () => {
  const replays = [
    { bug: "a", check: "broad", ...caught },
    { bug: "b", check: "broad", ...caught, neighbor: "fail" },
    { bug: "b", check: "narrow", ...caught },
    { bug: "a", check: "broken", ...caught, fixed: "fail" },
    { bug: "c", check: "pending", ...caught, fixed: "unknown" },
    { bug: "a", check: "pending", ...caught, neighbor: "unknown" },
    { bug: "c", check: "narrow", ...caught, before: "unknown" },
  ];
  const result = run({ bugs: ["a", "b", "c"], replays });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.percent, 33.33);
  assert.deepEqual(report.covered, ["b"]);
  assert.deepEqual(report.checks, [
    { check: "broad", caught: 0, unique: 0, blockedBy: ["b"] },
    { check: "broken", caught: 0, unique: 0, blockedBy: ["a"] },
    { check: "narrow", caught: 1, unique: 1, blockedBy: [] },
    { check: "pending", caught: 0, unique: 0, blockedBy: [] },
  ]);
  const reversed = run({ bugs: ["c", "b", "a"], replays: replays.toReversed() });
  assert.equal(reversed.stdout, result.stdout);
});

test("an inventory without replays reports zero, not an empty success", () => {
  const result = run({ bugs: ["one"], replays: [] });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    total: 1, percent: 0, covered: [], uncovered: ["one"], unplayed: ["one"], checks: [],
  });
});

test("malformed, conflicting or out-of-scope evidence fails without emitting raw data or partial counts", () => {
  const row = { bug: "one", check: "guard", ...caught };
  for (const ledger of [
    "private input", { bugs: [], replays: [] }, { bugs: ["one", "one"], replays: [row] },
    '{"bugs":["one","two"],"bugs":["one"],"replays":[]}',
    '{"bugs":["one"],"replays":[{"bug":"one","check":"lint","before":"missed","before":"caught","fixed":"pass","neighbor":"pass"}]}',
    { bugs: ["two"], replays: [row] }, { bugs: ["one"], replays: [row, { ...row, before: "missed" }] },
    { bugs: ["one"], replays: [{ ...row, before: "timeout" }] },
    { bugs: ["one"], replays: [{ ...row, neighbor: undefined }] },
    { bugs: ["one"], replays: [{ ...row, transcript: "private input" }] },
  ]) {
    const result = run(ledger);
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /private input/);
  }
});
