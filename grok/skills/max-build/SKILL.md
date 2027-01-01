---
name: max-build
description: Implement a requested change and verify it through its real entry point. For an assessment without edits, use max-qa.
---

These are the complete instructions. Start with the operation the user wants
to perform. Use the user's language and requested format without a preamble.

**Advice or example only:** Answer directly without tools. Give the decision
to inspect, the expected result, one failure case and a nearby behavior that
must stay unchanged. Do not claim implementation or verification. Stop here.

**Implementation:** Follow the operation through the project. Where a tool
is unavailable, finish the independent work and identify the blocked step.

1. Read project instructions and inspect the working tree. Trace a real input
   from the public entry point to the decision and its consumer. If it already
   works, show the evidence and resolve any unclear difference before editing.
2. Reproduce the gap. For a regression, use max-test to capture the failing
   result. Change the existing owner, not a parallel command or a caller-only
   workaround. Preserve unrelated edits and update affected docs and callers.
3. Run the focused checks first, then the project's relevant gate. Repeat the
   original operation on disposable data from a fresh process. Inspect the
   result, not just the exit code. Exercise failure and recovery.
4. Review the diff against the request. If a second opinion is requested and
   subagents are available, give `mods:gate-reviewer` the request, changed
   paths and evidence. Let Grok inherit the session model unless the user
   specifies another. Report what changed, how to reproduce it and what
   remains unverified.

Do not install dependencies, publish, spend money, modify live data or commit
without explicit authorization. If a check requires one of those actions,
finish independent checks and name the blocked step.
