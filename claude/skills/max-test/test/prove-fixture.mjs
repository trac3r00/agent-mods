import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/prove.mjs", import.meta.url));
export const flags = ["a", "b", "c"].map((name) => ({ name, values: [false, true] }));
export const RULE_FROM_REQUIREMENT = "export const holds = ([passed, reviewed, owner], out) => out === (passed && (reviewed || owner));\n";
export const RIGHT = "export const release = (passed, reviewed, owner) => passed && (reviewed || owner);\n";
export const CONTRACT = {
  claim: "release exactly when tests passed and a reviewer or the owner approved",
  target: "implementation",
  subject: { module: "subject.mjs", export: "release" },
  invariant: { module: "invariant.mjs", export: "holds" },
  domain: flags,
  assumptions: ["all three flags are booleans"],
};

export function fixture(t, { contract = {}, invariant = RULE_FROM_REQUIREMENT, subject = RIGHT } = {}) {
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

export function cli(...args) {
  const run = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 60_000 });
  return { code: run.status, stdout: run.stdout, stderr: run.stderr };
}

export function declared(t, options) {
  const made = fixture(t, options);
  const run = cli("declare", made.path);
  assert.equal(run.code, 0, run.stderr);
  return made;
}
