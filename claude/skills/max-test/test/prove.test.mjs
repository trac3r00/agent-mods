import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs, { existsSync, linkSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { check, evaluateDomain } from "../scripts/prove.mjs";
import { cli, CONTRACT, declared, fixture, flags, RIGHT, RULE_FROM_REQUIREMENT } from "./prove-fixture.mjs";

const WRONG = "export const release = (passed, reviewed, owner) => passed && reviewed || owner;\n";
const sha = (text) => createHash("sha256").update(text).digest("hex");

/** A refusal (exit 2) must not leave a result on stdout. */
function refused(path, message, ...args) {
  const run = cli("check", path, ...args);
  assert.equal(run.code, 2, run.stdout + run.stderr);
  assert.equal(run.stdout, "");
  assert.match(run.stderr, message);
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
    const { dir } = fixture(t, { subject: null });
    const { holds } = await import(pathToFileURL(join(dir, "invariant.mjs")).href);
    const accepted = [];
    let rejected = 0;
    for (let table = 0; table < 256; table++) {
      const release = (a, b, c) => Boolean((table >> (a * 4 + b * 2 + Number(c))) & 1);
      const result = await evaluateDomain({ domain: flags, total: 8 }, release, holds);
      if (result.counterexample) {
        const { input, output } = result.counterexample;
        assert.equal(output, release(...input));
        assert.equal(holds(input, output), false);
        rejected++;
      } else accepted.push({ table, executed: result.executed });
    }
    assert.deepEqual(accepted, [{ table: 0b1110_0000, executed: 8 }]);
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
    ["an inherited JSON conversion", "Object.prototype.toJSON = () => true;\nexport const release = () => ({ wrong: true });\n", "export const holds = (_, out) => out === true;\n"],
    ["a named field lost from an array", "export const release = () => Object.assign([1], { total: 2 });\n", "export const holds = (_, out) => !('total' in out);\n"],
    ["a hidden flag lost from an object", "export const release = () => Object.defineProperty({}, 'blocked', { value: true });\n", "export const holds = (_, out) => !out.blocked;\n"],
    ["negative zero changed to positive zero", "export const release = () => Math.ceil(-0.5);\n", "export const holds = (_, out) => Object.is(out, 0);\n"],
    ["a raw JSON wrapper changed to a number", "export const release = () => [JSON.rawJSON('42')];\n", "export const holds = (_, out) => out[0] === 42;\n"],
  ]) {
    test(name, (t) => {
      const { path } = declared(t, { subject, invariant });
      const report = failed(path);
      assert.deepEqual(report.input, [false, false, false]);
      if (name === "a throwing subject") {
        assert.equal(Object.hasOwn(report, "output"), false);
        assert.match(report.reason, /boom/);
      }
    });
  }

  test("nested JSON with an own __proto__ key survives a full check", (t) => {
    const { path } = declared(t, {
      subject: `export const release = () => [null, {"nested": {["__proto__"]: [1, false]}}];`,
      invariant: `export const holds = (_, out) => out[0] === null && Object.hasOwn(out[1].nested, "__proto__") && out[1].nested.__proto__[1] === false;`,
    });
    const run = cli("check", path);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).cases.executed, 8);
  });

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
    refused(path, /without a result/, "--timeout", "1");
  });

  test("a subject that hangs", (t) => {
    const { path } = declared(t, { subject: "export const release = () => { for (;;); };\n" });
    refused(path, /timed out after 1s/, "--timeout", "1");
  });

  for (const count of [1, 8]) {
    test(`the subject cannot report ${count} cases on behalf of the checker`, (t) => {
      const message = `import { parentPort } from "node:worker_threads";\nparentPort.postMessage({ executed: ${count} });\n`;
      const { path } = declared(t, { subject: message + WRONG });
      refused(path, /unexpected worker message/);
    });
  }
});

describe("missing proof", () => {
  test("a stdin program can import the checker without running its CLI", () => {
    const url = new URL("../scripts/prove.mjs", import.meta.url);
    const result = spawnSync(process.execPath, ["--input-type=module", "-"], {
      input: `import { check } from ${JSON.stringify(url.href)}; console.log(typeof check);`,
      encoding: "utf8", timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "function");
  });

  for (const [route, dependency] of [
    ["directly", 'import { holds } from "./invariant.mjs";'],
    ["via a re-export", 'import { holds } from "./bridge.mjs";'],
  ]) {
    test(`the subject cannot use the rule ${route}`, (t) => {
      const subject = `${dependency}\nexport const release = (...args) => holds(args, true);`;
      const { path, put } = declared(t, { subject });
      put("bridge.mjs", 'export { holds } from "./invariant.mjs";');
      refused(path, /subject must not import/);
    });
  }

  test("catching a denied dynamic rule import cannot hide it", (t) => {
    const { path } = declared(t, { subject: `await import("./invariant.mjs?copy").catch(() => {});\n${RIGHT}` });
    refused(path, /subject must not import/);
  });

  for (const name of ["subject", "invariant"]) {
    test(`the ${name} changes between reading the contract and loading the worker`, async (t) => {
      const { dir, path, put } = declared(t);
      const file = join(dir, `${name}.mjs`);
      const read = fs.readFileSync;
      const hook = t.mock.method(fs, "readFileSync", (p, ...options) => {
        const bytes = read(p, ...options);
        if (p === file) put(`${name}.mjs`, `${bytes}\n`);
        return bytes;
      });
      syncBuiltinESMExports();
      try {
        await assert.rejects(check(path), /changed before execution/);
      } finally {
        hook.mock.restore();
        syncBuiltinESMExports();
      }
    });
  }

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

  test("a domain number that would be reported as null is refused before declaration", (t) => {
    const { path, put } = fixture(t);
    put("contract.json", JSON.stringify({ ...CONTRACT, domain: [{ name: "n", values: ["overflow"] }] }).replace('"overflow"', "1e400"));
    const run = cli("declare", path);
    assert.equal(run.code, 2, run.stdout + run.stderr);
    assert.equal(existsSync(`${path}.lock`), false);
    refused(path, /values of n/);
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
