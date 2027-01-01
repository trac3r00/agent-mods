import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { check, declare } from "../scripts/prove.mjs";

const script = fileURLToPath(new URL("../scripts/prove.mjs", import.meta.url));
const flags = ["a", "b", "c"].map((name) => ({ name, values: [false, true] }));
const RULE_FROM_REQUIREMENT = "export const holds = ([passed, reviewed, owner], out) => out === (passed && (reviewed || owner));\n";
const RIGHT = "export const release = (passed, reviewed, owner) => passed && (reviewed || owner);\n";
const WRONG = "export const release = (passed, reviewed, owner) => passed && reviewed || owner;\n";
const CONTRACT = {
  claim: "release exactly when tests passed and a reviewer or the owner approved",
  target: "implementation",
  subject: { module: "subject.mjs", export: "release" },
  invariant: { module: "invariant.mjs", export: "holds" },
  domain: flags,
  assumptions: ["all three flags are booleans"],
};
const sha = (text) => createHash("sha256").update(text).digest("hex");

function fixture(t, { contract = {}, invariant = RULE_FROM_REQUIREMENT, subject = RIGHT } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "max-test-prove-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "contract.json");
  const put = (name, text) => writeFileSync(join(dir, name), text);
  const edit = (changes) => put("contract.json", JSON.stringify({ ...CONTRACT, ...contract, ...changes }));
  edit({});
  if (invariant !== null) put("invariant.mjs", invariant);
  if (subject !== null) put("subject.mjs", subject);
  return { dir, path, put, edit };
}

function cli(...args) {
  const run = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 60_000 });
  return { code: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** Declares, checks through the CLI and requires a refusal (exit 2) with no result on stdout. */
function refused(path, message, ...args) {
  const run = cli("check", path, ...args);
  assert.equal(run.code, 2, run.stdout + run.stderr);
  assert.equal(run.stdout, "");
  assert.match(run.stderr, message);
}

function declared(t, options) {
  const made = fixture(t, options);
  const run = cli("declare", made.path);
  assert.equal(run.code, 0, run.stderr);
  return made;
}

/** A counterexample: exit 1 and the failing input as JSON. */
function failed(path) {
  const run = cli("check", path);
  assert.equal(run.code, 1, run.stdout + run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.status, "counterexample");
  return report;
}

describe("calibration on three boolean inputs", () => {
  test("of all 256 truth tables exactly one is accepted, after all 8 cases", async (t) => {
    const { path, put } = fixture(t, { subject: null });
    await declare(path);
    const accepted = [];
    let rejected = 0;
    for (let table = 0; table < 256; table++) {
      put("subject.mjs", `export const release = (a, b, c) => Boolean((${table} >> (a * 4 + b * 2 + Number(c))) & 1);\n`);
      const { exitCode, report } = await check(path);
      if (exitCode === 0) accepted.push({ table, cases: report.cases });
      else if (exitCode === 1) rejected++;
    }
    assert.deepEqual(accepted, [{ table: 0b1110_0000, cases: { executed: 8, total: 8 } }]);
    assert.equal(rejected, 255);
  });

  test("CLI reports the right rule with what it covered", (t) => {
    const { dir, path } = declared(t);
    const run = cli("check", path);
    assert.equal(run.code, 0, run.stderr);
    const hashOf = (name) => sha(readFileSync(join(dir, name)));
    assert.deepEqual(JSON.parse(run.stdout), {
      status: "proved",
      target: "implementation",
      claim: CONTRACT.claim,
      cases: { executed: 8, total: 8 },
      sha256: { contract: hashOf("contract.json"), invariant: hashOf("invariant.mjs"), subject: hashOf("subject.mjs") },
      assumptions: CONTRACT.assumptions,
      scope: "this exported function on the listed domain only",
    });
  });

  test("CLI names the first failing input of a wrong rule", (t) => {
    const { path } = declared(t, { subject: WRONG });
    const report = failed(path);
    assert.deepEqual(report.input, [false, false, true]);
    assert.equal(report.output, true);
  });

  test("a model target claims nothing about an implementation", (t) => {
    const { path } = declared(t, { contract: { target: "model" } });
    const run = cli("check", path);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).scope, "model only: says nothing about any implementation");
  });
});

describe("what does not count as a pass", () => {
  for (const [name, subject, invariant] of [
    ["a truthy invariant result", RIGHT, "export const holds = () => 1;\n"],
    ["a promise from the invariant", RIGHT, "export const holds = async () => true;\n"],
    ["a throwing invariant", RIGHT, "export const holds = () => { throw new Error('boom'); };\n"],
    ["a throwing subject", "export const release = () => { throw new Error('boom'); };\n", "export const holds = () => true;\n"],
    ["undefined output", "export const release = () => {};\n", "export const holds = () => true;\n"],
    ["NaN output", "export const release = () => ({ n: NaN });\n", "export const holds = () => true;\n"],
    ["a Map as output", "export const release = () => new Map();\n", "export const holds = () => true;\n"],
  ]) {
    test(name, (t) => {
      const { path } = declared(t, { subject, invariant });
      assert.deepEqual(failed(path).input, [false, false, false]);
    });
  }

  test("a subject that changes its argument cannot change what the next case or the invariant sees", (t) => {
    const { path } = declared(t, {
      contract: { domain: [{ name: "list", values: [[1]] }, { name: "again", values: [1, 2] }] },
      subject: "export const release = (list) => { list.push(2); return list.length; };\n",
      invariant: "export const holds = ([list], out) => list.length === 1 && out === 2;\n",
    });
    const run = cli("check", path);
    assert.equal(run.code, 0, run.stdout + run.stderr);
    assert.deepEqual(JSON.parse(run.stdout).cases, { executed: 2, total: 2 });
  });

  test("subject output on stdout stays out of the report", (t) => {
    const { path } = declared(t, { subject: `console.log("noise");\n${RIGHT}` });
    const run = cli("check", path);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).status, "proved");
  });

  test("a subject that exits the process with 0", (t) => {
    const { path } = declared(t, { subject: "export const release = () => process.exit(0);\n" });
    refused(path, /without a result/);
  });

  test("a subject whose promise never settles", (t) => {
    const { path } = declared(t, { subject: "export const release = () => new Promise(() => {});\n" });
    refused(path, /without a result/);
  });

  test("a subject that hangs", (t) => {
    const { path } = declared(t, { subject: "export const release = () => { for (;;); };\n" });
    refused(path, /timed out after 1s/, "--timeout", "1");
  });

  test("a result that covers fewer cases than the domain has", (t) => {
    const forged = 'import { parentPort } from "node:worker_threads";\nparentPort.postMessage({ executed: 1 });\n';
    const { path } = declared(t, { subject: forged + RIGHT });
    refused(path, /1 of 8 cases/);
  });
});

describe("missing proof", () => {
  test("no contract", (t) => {
    const { dir } = fixture(t);
    refused(join(dir, "absent.json"), /cannot read contract/);
  });

  test("unparsable contract", (t) => {
    const { path, put } = fixture(t);
    put("contract.json", "{");
    refused(path, /cannot read contract/);
  });

  test("no lock", (t) => {
    const { path } = fixture(t);
    refused(path, /no lock/);
  });

  for (const [name, change] of [
    ["invariant", ({ put }) => put("invariant.mjs", `${RULE_FROM_REQUIREMENT}// weakened\n`)],
    ["domain", ({ edit }) => edit({ domain: flags.slice(0, 2) })],
    ["assumptions", ({ edit }) => edit({ assumptions: ["something else"] })],
    ["claim", ({ edit }) => edit({ claim: "something weaker" })],
  ]) {
    test(`lock is stale after editing the ${name}`, (t) => {
      const made = declared(t);
      change(made);
      refused(made.path, /stale lock/);
    });
  }

  test("declare never overwrites a lock", (t) => {
    const { path, edit } = declared(t);
    const lock = readFileSync(`${path}.lock`, "utf8");
    edit({ claim: "something weaker" });
    const run = cli("declare", path);
    assert.equal(run.code, 2);
    assert.match(run.stderr, /already exists/);
    assert.equal(readFileSync(`${path}.lock`, "utf8"), lock);
  });

  for (const [name, contract, message] of [
    ["no claim", { claim: undefined }, /claim/],
    ["unknown target", { target: "system" }, /target/],
    ["no subject", { subject: undefined }, /subject/],
    ["no subject export", { subject: { module: "subject.mjs" } }, /subject\.export/],
    ["no invariant", { invariant: undefined }, /invariant/],
    ["empty assumptions", { assumptions: [] }, /assumptions/],
    ["blank assumption", { assumptions: [" "] }, /assumptions/],
    ["empty domain", { domain: [] }, /domain/],
    ["variable with no values", { domain: [{ name: "a", values: [] }] }, /values/],
    ["duplicate values", { domain: [{ name: "a", values: [{ x: 1, y: 2 }, { y: 2, x: 1 }] }] }, /duplicate value/],
    ["duplicate variable names", { domain: [flags[0], flags[0]] }, /duplicate name/],
    ["more cases than maxCases", { maxCases: 7 }, /8 cases.*maxCases 7/],
    ["more cases than the default limit", { domain: Array.from({ length: 20 }, (_, i) => ({ name: `v${i}`, values: [0, 1] })) }, /maxCases 1000000/],
    ["unknown key", { sample: 10 }, /unknown key.*sample/],
    ["unknown nested key", { subject: { module: "subject.mjs", export: "release", mock: true } }, /unknown key.*mock/],
  ]) {
    test(name, (t) => {
      const { path } = fixture(t, { contract });
      const run = cli("declare", path);
      assert.equal(run.code, 2, run.stdout + run.stderr);
      assert.match(run.stderr, message);
      assert.equal(existsSync(`${path}.lock`), false);
      refused(path, message);
    });
  }

  test("missing subject module", (t) => {
    const { path } = declared(t, { subject: null });
    refused(path, /subject\.mjs/);
  });

  test("missing subject export", (t) => {
    const { path } = declared(t, { subject: "export const other = 1;\n" });
    refused(path, /no function export "release"/);
  });

  test("missing invariant export", (t) => {
    const { path } = declared(t, { invariant: "export const other = 1;\n" });
    refused(path, /no function export "holds"/);
  });

  test("invariant and subject in the same file, under another name", (t) => {
    const both = RULE_FROM_REQUIREMENT + RIGHT;
    const { dir, path, edit } = fixture(t, { subject: both, invariant: null });
    linkSync(join(dir, "subject.mjs"), join(dir, "invariant.mjs"));
    for (const module of ["./subject.mjs", "invariant.mjs"]) {
      edit({ invariant: { module, export: "holds" } });
      const run = cli("declare", path);
      assert.equal(run.code, 2, run.stdout + run.stderr);
      assert.match(run.stderr, /same file/);
    }
  });

  test("a subject later made the same file as the invariant", (t) => {
    const { dir, path } = declared(t, { subject: null, invariant: RULE_FROM_REQUIREMENT + RIGHT });
    linkSync(join(dir, "invariant.mjs"), join(dir, "subject.mjs"));
    refused(path, /same file/);
  });

  for (const [name, invariant] of [
    ["imports the subject", `import { release } from "./subject.mjs";\nexport const holds = (args, out) => out === release(...args);\n`],
    ["imports it dynamically in a branch never taken", `export const holds = (args) => args.length > 0 || import("./subject.mjs");\n`],
    ["requires it", `export const holds = (args) => args.length > 0 || require("./subject.mjs");\n`],
  ]) {
    test(`an invariant that ${name}`, (t) => {
      const { path } = fixture(t, { invariant });
      const run = cli("declare", path);
      assert.equal(run.code, 2, run.stdout + run.stderr);
      assert.match(run.stderr, /invariant.*must not import/);
    });
  }

  test("an invariant that re-exports from the subject", (t) => {
    const { path } = declared(t, { invariant: 'export { release as holds } from "./subject.mjs";\n' });
    refused(path, /invariant.*must not import/);
  });
});
