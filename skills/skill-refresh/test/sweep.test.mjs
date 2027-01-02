import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../scripts/sweep.mjs", import.meta.url));
const invoke = (args, input = "") => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", input });

test("the bundled queue round-trips and omissions remain visible to the caller", () => {
  const listed = invoke([]);
  assert.equal(listed.status, 0, listed.stderr);
  const rows = JSON.parse(listed.stdout);
  const receipts = rows.map(({ url }) => ({ url, status: "read", note: "Synthetic receipt" }));
  const checked = invoke(["--check"], JSON.stringify({ receipts }));
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(JSON.parse(checked.stdout).read, rows.length);
  const extra = ["https://example.org/new"];
  const gap = invoke(["--check"], JSON.stringify({ extra, receipts }));
  assert.equal(gap.status, 1);
  assert.deepEqual(JSON.parse(gap.stdout).missing, extra);
  assert.equal(invoke(["--check"], "{").status, 2);
  assert.equal(invoke(["--check"], "{}").status, 2);
  assert.equal(invoke(["--write"]).status, 2);
});
