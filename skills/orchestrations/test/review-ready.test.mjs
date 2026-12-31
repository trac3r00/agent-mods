import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../scripts/review-ready.mjs", import.meta.url));

const BRIEF = `# fix: parser keeps trailing commas

## Acceptance checks
Each must pass; run them yourself before reporting.
- \`node --test test/parser.test.mjs\` -> all tests pass
- \`git diff --check\` -> no output
`;

const TESTS = "- `node --test test/parser.test.mjs` -> exit 0; ℹ tests 4, pass 4, fail 0, skipped 0";
const DIFF = "- `git diff --check` -> exit 0; no output";

const report = ({ status = "STATUS: done", checks = `${TESTS}\n${DIFF}`, open = "none" } = {}) => `${status}
The parser keeps trailing commas.

## Changed
- src/parser.mjs: keep the last comma

## Checks
${checks}

## Open
${open}
`;

function check(t, { brief = BRIEF, text = report() } = {}) {
  const run = mkdtempSync(join(tmpdir(), "review-ready-test-"));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  mkdirSync(join(run, "a"));
  if (brief !== null) writeFileSync(join(run, "a", "brief.md"), brief);
  if (text !== null) writeFileSync(join(run, "a", "report.md"), text);
  const r = spawnSync(process.execPath, [script, "--run", run, "--job", "a"], { encoding: "utf8", timeout: 10000 });
  assert.equal(r.error, undefined);
  return { code: r.status, out: r.stdout };
}

test("complete passing evidence is ready for review and is not accepted", (t) => {
  const zeroCounts = `${TESTS}\n- \`git diff --check\` -> exit 0; 0 failed, 0 errors, 0 tests failed, errors: 0`;
  for (const text of [report(), report({ open: "- None." }), report({ checks: zeroCounts }), report().replaceAll("\n", "\r\n")]) {
    const r = check(t, { text });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^READY_FOR_REVIEW a: 2 /);
    assert.match(r.out, /Nothing is accepted/);
  }
});

test("a brief that expects a non-zero exit is met only by that exit", (t) => {
  const brief = "## Acceptance checks\n- `node orch.mjs gate` -> exit 2, prints DENY\n";
  const run = (result) => check(t, { brief, text: report({ checks: `- \`node orch.mjs gate\` -> ${result}` }) }).code;
  assert.equal(run("exit 2; DENY small-model: gate failed"), 0);
  assert.equal(run("exit 0; ALLOW small-model"), 1);
});

const rejected = [
  ["no report", { text: null }, /report\.md is missing/],
  ["no brief", { brief: null }, /brief\.md is missing/],
  ["a brief with no checks", { brief: "# fix\n" }, /no acceptance checks/],
  ["a brief check no script can match", { brief: `${BRIEF}- the page looks right\n` }, /unreadable acceptance check/],
  ["a blocked job", { text: report({ status: "STATUS: blocked" }) }, /first line/],
  ["a failed job", { text: report({ status: "STATUS: failed" }) }, /first line/],
  ["an incomplete job", { text: report({ status: "STATUS: incomplete" }) }, /first line/],
  ["a bare success claim", { text: "STATUS: done\nAll good, exit 0.\n" }, /no result for `git diff --check`/],
  ["prose instead of check lines", { text: report({ checks: "All checks passed." }) }, /unreadable check line/],
  ["a claim with no exit code", { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> passed` }) }, /exit <code>/],
  ["an exit code with no output", { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 0` }) }, /no literal output/],
  ["the unfilled template", { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 0; <the literal result line>` }) }, /no literal output/],
  ["a missing check", { text: report({ checks: TESTS }) }, /no result for `git diff --check`/],
  ["a non-zero exit", { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 2; trailing whitespace` }) }, /exit 2, expected 0/],
  ["failures behind exit 0", { text: report({ checks: `- \`node --test test/parser.test.mjs\` -> exit 0; pass 3, fail 1\n${DIFF}` }) }, /failed or not run/],
  ["an uncounted failure behind exit 0", { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 0; failed to read the index` }) }, /failed or not run/],
  ["a failure mark behind exit 0", { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 0; ✖ parser keeps commas` }) }, /failed or not run/],
  ["a thrown error behind exit 0", { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 0; AssertionError: expected 1 to equal 2` }) }, /failed or not run/],
  ["a run with no tests", { text: report({ checks: `- \`node --test test/parser.test.mjs\` -> exit 0; tests 0, pass 0, fail 0\n${DIFF}` }) }, /failed or not run/],
  ["a check reported as not run", { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 0; not run, no git here` }) }, /failed or not run/],
  ["a failed extra check", { text: report({ checks: `${TESTS}\n${DIFF}\n- \`bun lint\` -> exit 1; 3 errors` }) }, /`bun lint`: exit 1/],
  ["an earlier failure of a check that later passed", { text: report({ checks: `- \`git diff --check\` -> exit 2; whitespace\n${TESTS}\n${DIFF}` }) }, /exit 2, expected 0/],
  ["an open blocker", { text: report({ open: "Blocked: the fixture needs a token." }) }, /Open is not "none"/],
  ["a blocker in a second Open section", { text: `${report()}\n## Open\nwindows untested\n` }, /Open is not "none"/],
  ["a report cut off before Open", { text: report().split("## Open")[0] }, /Open is not "none"/],
  ["no Changed section", { text: report().replace("## Changed", "## Notes") }, /Changed is empty/],
];

test("anything short of complete passing evidence is not ready, with the reason", async (t) => {
  for (const [name, input, reason] of rejected) {
    await t.test(name, (t) => {
      const r = check(t, input);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /^NOT_READY a\n/);
      assert.match(r.out, reason);
    });
  }
});

test("bad usage exits 2, apart from a verdict", () => {
  for (const args of [[], ["--run", "x"], ["--nope"]]) {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 10000 });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /^usage: /);
  }
});
