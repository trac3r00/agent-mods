---
name: max-test
description: "Run, write or harden tests. Use for test suites, reported bugs, regressions, invariants, fuzzing or slow CI. Not for user-journey QA (max-qa)."
metadata:
  version: "1.10.0"
  status: "1.0 bugs tied baseline; new selection behavior not yet compared"
---

# max-test

**Run only** (“테스트만 돌려”): use the project's test command as requested.
If no suite is named, run the tests the change reaches first
(`node <skill-dir>/../max-build/scripts/harness.mjs test`), then applicable full checks.
For Apple platform coverage, use the [Apple matrix](apple.md) below unless
the user restricted the run to a particular command.
Report failures, skips and blockers and stop. No edits, snapshot updates
or mutations. A failing test does not authorize a product fix.

For `$max-test [mode] <task>`, `/skill:max-test` or plain requests, choose
by the result requested. Honor a named mode within the user's limits.

| Requested result | Procedure |
| --- | --- |
| Test an Xcode scheme or check a page in Safari across Apple devices | Run the [Apple matrix](apple.md) with the project's scheme or URL and expected text. |
| Fix or test a problem someone reported | [dogfood](dogfood/MODE.md): replay the report first, then vary what could have mattered. The default when a real report exists. |
| Cover a specific behavior without a report | Follow the caller below. |
| Which checks would have caught past failures? | [Guardrail coverage](bugs/references/guardrails.md): audit the bug inventory and replay evidence. No new tests or CI changes for a report. |
| Regressions from bug history or implicit invariants | [bugs](bugs/MODE.md): replay each fix against the old behavior. Prove the invariant or shrink the counterexample. |
| Known or new bugs in an npm dependency | [upstream](bugs/references/upstream.md): look the dependencies up in the TLA-ts bug index, then find, audit or prepare a report. |
| Generated inputs for a parser or state machine | [fdd](fdd/MODE.md): shrink failing inputs into regression cases. |
| Audit test value, flakes or CI time and cost | [Evidence review](ci-test-rebuild/references/audit.md). Report only; no rebuild, test removal or CI dispatch. |
| Faster JS/TS tests or CI | [ci-test-rebuild](ci-test-rebuild/MODE.md): compare the same checks before and after and run its failure probes. |
| Test-first work or TDD | [tdd](references/tdd.md): record the failing test before the change that passes it. |
| A rule that must hold for every input of a finite domain, or "prove it" | [proof](references/proof.md): declare the rule first, then check every case. |

Finding the cause of one live crash belongs to `debugging`, product speed to `max-fast`, real
user journeys to `max-qa`. Read only relevant modes and language or framework
guidance. Resolve mode links from their own folder. Share fixtures, retain each
required check and report once. Parallel suites need isolated state. Run
mutations and timing comparisons serially.

## Readiness and release evidence

For each affected component, distinguish “cannot start”, “ran and failed”
and “ran but did not exercise the change”. Record the clean setup, tool
versions, exact command, selected cases, skips and observed failure or result.
Tie the run to the source and build ID. A cached pass on another revision or
zero selected cases leaves coverage unknown. With test authoring in scope,
replay one plausible fault in a disposable copy and identify the assertion
that catches it. For run-only work use existing evidence, never inject faults.
Return the run reference for `tests`; leave packaged startup to the caller.

When implementing product tests, give each user outcome a stable test ID
and keep its success and failure probes in the project's normal suite.
For a later feature, reuse those probes against the new build. Identify
which old consumer could break and exercise it alongside the new one.
Keep a reproducer for each newly discovered gap. Extend the existing
verification entry, not a second suite that only the author knows to run.

## Follow the caller

Find the input a real caller supplies and the result it consumes. Derive
expected values from the contract. Cover the normal case and the most costly
boundary or failure. A replacement implementation with identical outputs
and effects should still pass.

For “retry must not duplicate an order”, lose the first response **after**
the write. Retry with the same key and read back one order. Use a different
key to show legitimate orders still work. Counting calls to a private save
helper would miss a duplicate created downstream.

Never reach green by skipping or focusing a test, loosening an assertion
or catching the error. `node <skill-dir>/../max-build/scripts/slop.mjs check`
(max-build is a core sibling) fails added skips, focuses, suppressions and
empty catch handlers.

## Check new tests against a plausible fault

In a disposable copy of the tested revision, run:

```sh
node <skill-dir>/scripts/mutate.mjs <mutations.json> --cmd "<focused test command>"
```

`<skill-dir>` is the max-test folder. Give [mutate.mjs](scripts/mutate.mjs)
a JSON array of `{ "file", "find", "replace", "note" }` entries with one
exact match each. Reverse each fix, violate each retained invariant and
challenge each calibrated oracle separately. Keep the file with the tests or
in the report and include the result table.

The original must pass. Inspect each `killed` result: a nonzero exit or
expiry of `--timeout <seconds>` counts to the script, but only the intended assertion proves the
test caught the fault. Exit 0 requires all kills and byte restoration.
Exit 1 means a survivor or failed restore; 2 means setup or input error.
After interruption, check restoration before continuing. If it failed, stop
and use the reported backup. Report survivors and unverified cases separately.

## Name the evidence

Say which you have: tests (the cases that ran), fuzzing (generated cases within
a budget), or a [bounded proof](references/proof.md) (every case of a declared
finite domain, from a successful check in this session). Only the last may be
called proved by `prove.mjs`. In `bugs` mode keep the qualified verdicts
`proven (types)`, `proven (exhaustive)` and `proven (tool)` with their own evidence.
