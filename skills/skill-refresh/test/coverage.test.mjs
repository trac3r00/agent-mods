import assert from "node:assert/strict";
import { test } from "node:test";
import { assessCoverage } from "../scripts/coverage.mjs";

const account = "https://x.com/lee";
const first = `${account}/status/1`;
const next = `${account}/status/2`;
const queue = [account, first, next];
const receipt = (url, status = "read") => ({ url, status, note: "Checked original" });

test("a checked profile never substitutes for a missing or inaccessible post", () => {
  assert.deepEqual(assessCoverage(queue, [receipt(account), receipt(next, "blocked")]), {
    complete: false, read: 1, total: 3, missing: [first], blocked: [next], partial: [],
  });
  assert.deepEqual(assessCoverage(queue, [receipt(next), receipt(first), receipt(account, "partial")]), {
    complete: false, read: 2, total: 3, missing: [], blocked: [], partial: [account],
  });
});

test("a new discovery reopens a complete queue regardless of receipt order", () => {
  const receipts = [receipt(next), receipt(account), receipt(first)];
  assert.equal(assessCoverage(queue, receipts).complete, true);
  const result = assessCoverage([...queue, "https://example.org/guide"], receipts);
  assert.equal(result.complete, false);
  assert.deepEqual(result.missing, ["https://example.org/guide"]);
});

test("rejects false coverage from unknown, duplicate or unsupported evidence", () => {
  for (const rows of [
    [receipt(account), receipt(account)], [receipt("https://example.org/other")],
    [receipt(first, "skimmed")], [{ ...receipt(first), note: " " }], [null],
  ]) assert.throws(() => assessCoverage(queue, rows), TypeError);
  assert.throws(() => assessCoverage([], []), TypeError);
  assert.throws(() => assessCoverage([first, first], [receipt(first)]), TypeError);
  assert.throws(() => assessCoverage([first, "https://twitter.com/lee/status/1?s=20"], []), TypeError);
  assert.throws(() => assessCoverage([first, `${first}#reply`], []), TypeError);
});
