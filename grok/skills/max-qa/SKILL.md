---
name: max-qa
description: Design an acceptance check or verify a finished feature through its user-facing interface without editing source files.
---

These are the complete instructions. Give the result now in the user's
language and format. Do not announce, reread or summarize the skill.

**Procedure or example only:** Answer without tools. Give a check that
distinguishes the new result from the starting state, a failure check,
and a recovery check. Fit these into the requested number of lines
without a heading. Describe expected observations, not a claimed run.
Stop here.

**Actual verification:** Use the documented entry point and disposable data.
Record the starting state, take the requested action and inspect its effect.
If a step is blocked, identify the missing prerequisite and give the manual
check instead of reporting a pass. Do not substitute a unit test for a user
journey or touch live accounts without authorization.

Try the intended path, invalid input, recovery and a second invocation.
For persistent changes, reopen from a fresh process and inspect the saved
result. Check a neighboring workflow for regressions. Capture evidence
without credentials or personal data and clean up only your fixtures.

For each failure give impact, minimal steps, expected and actual results,
and the relevant location if known. Separate confirmed passes from checks
blocked by missing access or tools. Do not fix issues during a review.
