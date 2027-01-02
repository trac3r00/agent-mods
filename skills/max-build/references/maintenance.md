# Repository maintenance prompts

Copy **one** request below, replacing its placeholders. To tailor it without
running it, use `$max-build prompt ask <idea>` instead. For example:
`$max-build prompt ask Find where concurrent tool calls cost us time in this repo`.
Use only the requested scope. These are starting points, not a checklist to
run on every build. If a named skill isn't installed, say which check is missing.

For nine more examples, including historical regression coverage, review
quality and restarting a drifting task, see [field notes](field-notes.md).

These adapt [Theo's ten prompts](https://x.com/theo/status/2136193752117252340).
The links go to the individual originals. Their deadlines, spend, machine
access, PR and merge instructions are not permissions. Report missing evidence;
never substitute another account, machine or paid service.

## Start with evidence

1. [History retention](https://x.com/theo/status/2136193754206015597)

   ```text
   $max-build Audit only: can the coding agents on <approved machines>
   retain six months of local history? Give me the effective setting,
   evidence, gaps and smallest reversible change per client. Don't read
   conversations or change settings.
   ```

   Check the installed version's documented defaults, overrides, cleanup jobs,
   size caps and organization policy. Distinguish a configured time limit from
   actual coverage: old file dates don't guarantee future retention. Report
   unsupported settings and unreachable hosts as unknown. Before an approved
   change, explain privacy and storage costs, preserve the old value, then
   verify the effective setting after reload. Never copy histories to test it.

2. [Compute](https://x.com/theo/status/2136193755938222190)

   ```text
   $max-fast Diagnose only: use <approved run records> to find recurring
   CPU, memory or runner bottlenecks. Which job should we change first?
   Separate queue time from execution, estimate the upside and show what
   would disprove it.
   ```

3. [Tool waits](https://x.com/theo/status/2136193757372686745)

   ```text
   $max-fast Audit <sanitized timings> for tool waits. Count concurrent
   calls once per run. How much time overlaps, which tool runs alone
   longest and what would a 10x experiment need to prove? No edits.
   ```

4. [Runtime hunt](https://x.com/theo/status/2136193758953976207)

   ```text
   $max-fast Find a plausible 10x improvement in <user operation> from
   <existing profiles>. Compare independent explanations and check for
   slow networks or oversized inputs. Report the measured limit or missing
   evidence. Propose new benchmarks, don't run them. Diagnosis only.
   ```

5. [History to evals](https://x.com/theo/status/2136193760891724100)

   ```text
   $max-eval build an evaluation of recurring <failure> from
   <approved examples>. Draft cases in private scratch space. Include a
   nearby success and group related cases. Stop for input review, then
   grader review. Replay the original mistake only after run approval.
   No repository changes.
   ```

## Reduce maintenance work

6. [Slop and comments](https://x.com/theo/status/2136193762397438207)

   ```text
   $max-build Audit only: review every source and test file in <scope>
   for unnecessary code and misleading comments. Have a skeptic defend
   each candidate. Report unique removable lines by risk, protected cases,
   uncovered files and real bugs separately. No edits or issues.
   ```

   Inventory the scope first. Use [the existing categories](judgment.md#7-anti-slop-gate-check-before-closing)
   and concrete examples from this project. Record files read in full versus
   excluded or unreadable. A scan alone is not coverage. Check config, scripts,
   dynamic callers, public exports and downstream use. Have an independent
   reader argue for keeping each candidate; flag unreviewed ones. Union
   overlapping line ranges per file before totaling. Exclude uncertain savings.

   For a [comment audit](https://x.com/mattpocockuk/status/2123798388227403983),
   distinguish repetition, obsolete claims, excuses for a workaround, and
   non-obvious decisions. Verify staleness against behavior. Surface the defect
   behind an excuse. Preserve licenses, tool directives, public docs and
   constraints; propose a decision record only when the reasoning belongs
   beyond this line. Prefer a check for new violations to a blanket ban.

7. [Cost and latency](https://x.com/theo/status/2136193763924226372)

   ```text
   $max-fast Audit only: trace <operation> to repeat queries, overfetch,
   payloads, logging and idle jobs. Challenge each proposed saving against
   correctness and real unit costs. Separate measured delay, estimated
   spend and unknowns.
   ```

8. [Issues and PRs](https://x.com/theo/status/2136193765660610755)

   ```text
   $finish-pr Triage the open issues and PRs in <repo>. Protect recent
   maintainer activity, verify duplicates and fixes against current code,
   and show the uncertain cases and proposed comments. Do not post or
   close anything.
   ```

9. [Test value](https://x.com/theo/status/2136193767246094538)

   ```text
   $max-test Audit only: classify tests in <suite> as keep, trim or removal
   candidate. Protect real regression catches from the last 30 days. Show
   a surviving test that catches each proposed deletion's fault. No test
   changes.
   ```

10. [CI speed and cost](https://x.com/theo/status/2136193768747589704)

    ```text
    $max-test Audit only: can we halve <CI path> without losing checks?
    Show a 4x stretch case, the critical path, 30-day runner cost and risk.
    No dispatch, paid trials or workflow changes.
    ```

## Three ways to challenge a recommendation

These prompts are adaptations, not verbatim quotes.

- [Lauren Tan](https://x.com/poteto/status/2137630422595231887):
  “Which project principle favors this option? What would improve for the user,
  which subsystem metric would explain it, and what experiment would change
  your mind? Propose the earliest check that could prevent a repeat mistake.”
- [Matt Pocock](https://x.com/mattpocockuk/status/2075218406266036236):
  “Use our domain terms. Turn this proposal into the smallest end-to-end
  demonstration and its blockers. Check it separately against my request and
  our standards. Draft only; don't create tickets.”
- [Peter Steinberger](https://x.com/steipete/status/2064998499780084154):
  “Review this queue at its current revisions. Which items need my judgment,
  which have independent proof, and which overlap? Give each one an owner,
  next check and stop condition. Don't start workers or publish.”

## Decide what to do next

For each proposed change, give the affected operation, baseline, expected
or measured gain, risk (low/medium/high), strongest objection and next test.
Rank comparable wins by impact, then lower risk. Keep unknowns separate.
For an approved implementation, start with one independently verifiable
[slice](judgment.md#10-decision-log). Recheck it against the original goal,
not the number of findings, lines deleted or PRs opened.
