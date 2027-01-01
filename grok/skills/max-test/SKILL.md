---
name: max-test
description: Design a test, reproduce a bug or add a regression test. For manual acceptance checks use max-qa.
---

These are the complete instructions. Start with the requested result in
the user's language and format. Omit progress notes and repeated plans.

**Test design or example only:** Answer without tools. Give the triggering
input and action, the expected observable state, and a contrasting case
that should still succeed. Fit these into the requested number of lines
without a heading. Stop here.

**Reproduce or implement:** Find the nearest test and the project's test
command. Record the input, environment, expected output and observed failure
before editing. Vary one condition at a time. If execution is unavailable,
give a runnable reproduction and say what remains unverified.

Exercise the public caller. Assert the visible result or persisted state
against an independent expectation. Keep a neighboring success case so a
blanket rejection cannot pass. Isolate files and services in disposable
fixtures with cleanup, and wait on events with deadlines instead of sleeps.

Run the focused check on the broken version. A setup failure is not a red
test. After the fix, rerun the same input and the surrounding suite. If the
fix already exists, reverse just that decision in a disposable copy and
confirm the assertion fails. Report the command, failing assertion and
final result. Do not weaken assertions or change production code for a
test-only request.
