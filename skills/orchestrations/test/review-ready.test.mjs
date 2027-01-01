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

const DIRECTORY = Symbol("a directory where the file should be");

function check(t, { brief = BRIEF, text = report() } = {}) {
  const run = mkdtempSync(join(tmpdir(), "review-ready-test-"));
  t.after(() => rmSync(run, { recursive: true, force: true }));
  mkdirSync(join(run, "a"));
  for (const [name, content] of [["brief.md", brief], ["report.md", text]]) {
    if (content === DIRECTORY) mkdirSync(join(run, "a", name));
    else if (content !== null) writeFileSync(join(run, "a", name), content);
  }
  const r = spawnSync(process.execPath, [script, "--run", run, "--job", "a"], { encoding: "utf8", timeout: 10000 });
  assert.equal(r.error, undefined);
  assert.equal(r.stderr, "");
  return { code: r.status, out: r.stdout };
}

test("complete passing evidence is ready for review and is not accepted", (t) => {
  const diffOutput = (output) => report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 0; ${output}` });
  const passing = [
    "0 failed, 0 errors, 0 tests failed, errors: 0",
    "zero errors",
    "no tests failed, no tests skipped",
    "4 tests passed, 0 tests skipped",
    "4 passed 0 skipped 0 failed",
    "4 passed 0 skipped 0 todo",
    "4 tests passed; 0 tests were skipped",
    "Tests run: 10, Failures: 0, Errors: 0, Skipped: 0",
    "tests 4 pass 4 fail 0 skipped 0",
    "tests 4 skipped 0 pass 4 fail 0",
    "Summary: 4 passed 0 failed 0 skipped",
    "✓ tests: 4 pass: 4 failed: 0",
    "Tests: 0 failed 0 skipped 3 passed",
    "Tests: 3 passed 0 failed 0 skipped",
    "Tests: 4 pass 4 fail 0 skipped 0",
    "통과",
    "실패한 테스트 없음",
    "테스트 4개 통과, 실패 0, 오류 없음, 0건의 에러",
  ];
  for (const text of [report(), ...passing.map(diffOutput), report().replaceAll("\n", "\r\n")]) {
    const r = check(t, { text });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^READY_FOR_REVIEW a: 2 /);
    assert.match(r.out, /Nothing is accepted/);
  }
});

test("an unfilled brief cannot be satisfied by copying its command into a report", (t) => {
  for (const [command, expected] of [["<command>", "all pass"], ["node test", "<expected result>"], ["node <command>", "exit <code>"]]) {
    const brief = `## Acceptance checks\n- \`${command}\` -> ${expected}\n`;
    const text = report({ checks: `- \`${command}\` -> exit 0; all pass` });
    const result = check(t, { brief, text });
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /placeholder/);
  }
});

test("a brief that expects a non-zero exit is met only by that exit", (t) => {
  const brief = "## Acceptance checks\n- `node orch.mjs gate` -> exit 2, prints DENY\n";
  const run = (result) => check(t, { brief, text: report({ checks: `- \`node orch.mjs gate\` -> ${result}` }) }).code;
  assert.equal(run("exit 2; DENY small-model: gate failed"), 0);
  assert.equal(run("exit 0; ALLOW small-model"), 1);
});

const rejected = [
  ...["Summary: 2 failed 0 skipped", "Summary: 4 tests 3 passed 1 failed 0 errors", "Results: 1 error 0 warnings", "tests:4 pass:0 fail:4",
    "Tests: 1 failed 0 skipped 3 passed", "Tests: 4 pass 0 fail 4 skipped 0", "Tests: 1 error 0 warnings"].map((output) => [
    `nonzero failures in ${output}`,
    { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 0; ${output}` }) },
    /failed or not run/,
  ]),
  ["no report", { text: null }, /report\.md is missing/],
  ["no brief", { brief: null }, /brief\.md is missing/],
  ["a report that is a directory", { text: DIRECTORY }, /report\.md cannot be read: EISDIR/],
  ["a brief that is a directory", { brief: DIRECTORY }, /brief\.md cannot be read: EISDIR/],
  ["a command listed twice", { brief: `${BRIEF}- \`git diff --check\` -> no output\n` }, /`git diff --check` more than once/],
  [
    "a command listed with conflicting exits",
    { brief: `${BRIEF}- \`git diff --check\` -> exit 2\n`, text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 2; trailing whitespace` }) },
    /`git diff --check` more than once/,
  ],
  ...["- None.", "None", "none.", "- none"].map((open) => [`Open written as ${open}`, { text: report({ open }) }, /Open is not "none"/]),
  ...["no tests", "zero tests", "tests: 0", "tests 4 pass 0 fail 4 skipped 0", "tests 4 skipped 0 fail 1 pass 3", "2 failed 0 skipped", "3 errors 0 warnings", "10 errors", "errors: 10", "zero errors, 1 failed", "테스트 실패", "테스트 미실행", "테스트 0건", "실패 2", "오류: 3", "3개 실패", "10건의 오류"].map((output) => [
    `exit 0 with the output ${output}`,
    { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 0; ${output}` }) },
    /failed or not run/,
  ]),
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
  ["a passing extra check", { text: report({ checks: `${TESTS}\n${DIFF}\n- \`bun lint\` -> exit 0; OK` }) }, /not in the brief/],
  ["template followed by instructions", { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 0; <the literal result line> (replace me)` }) }, /no literal output/],
  ["two passing reports for one command", { text: report({ checks: `${TESTS}\n${TESTS}\n${DIFF}` }) }, /more than once/],
  ...["tests were not executed", "never executed", "tests did not run", "4 tests passed, 0 tests skipped, 1 failed",
    "4 tests passed, 1 skipped, 0 failed", "4 passed, skipped: 2", "4 passed, 2 tests were skipped",
    "ℹ tests 3, pass 2, fail 0, skipped 0, todo 1", "2 passed, 1 TODO",
    "Tests run: 0, Failures: 0, Errors: 0, Skipped: 0"].map(output => [
    output, { text: report({ checks: `${TESTS}\n- \`git diff --check\` -> exit 0; ${output}` }) }, /failed or not run/,
  ]),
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
