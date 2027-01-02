# Build a reproducible evaluation

Deliver a runnable evaluation and measured baseline using the project's
language, runner and existing model access. Leave the application unchanged.
Show the inputs and grader results at their respective reviews. Wait for
explicit approval at each. If either changes, regenerate the affected preview
and seek approval again before running it.

## Define what counts

Trace one request to the system that records the outcome. For
`/skill:max-eval build route support emails to the right queue`, inspect the
destination in the test inbox. A reply naming the correct queue with the
message filed elsewhere must fail. For skills, distinguish selection,
invocation and task success. Include requests that should not trigger.

Agree with the user on the population, slices, primary metric, unacceptable
failures, smallest useful change and treatment of ambiguous inputs.

## Review outcomes

When evaluating a reviewer, [Kush's distinction](https://x.com/kushxg/status/2112693802402189429)
matters: reproducing old review comments is not the same as preventing
defects. Freeze what was visible at the reviewed revision. Keep the actual
discussion, fixes, reverts and incident reports on the evaluator's side.

- For findings, group duplicates by defect. Adjudicate against the code,
  reproduction and contract. Track actionable, incorrect and unresolved
  findings separately. A thumbs-up or a matching human comment isn't proof.
- For reviewed changes, track confirmed corrections before merge and linked
  regressions or reverts within a fixed follow-up window. Untouched feedback
  may still be right. Inspect the cause of a revert. Include a known missed
  defect and a clean change that should get no finding.
- Use comparable risk and size groups. Show denominators for findings and
  changes separately. Missing follow-up or an open window is unknown, not
  incident-free. Observed outcomes alone do not establish causality.

## Session replay

For [recurring failures from agent history](https://x.com/theo/status/2136193760891724100),
apply the access rules below **before retrieval**. Have the evaluator:

1. Count independent incidents, not retries, copied transcripts or follow-ups.
   Group by the decision that went wrong and its observable consequence.
   Record coverage gaps by client, project and period. Give related sessions
   one split group, even across machines.
2. Reduce an incident to the smallest sanitized starting state and request
   that still require the decision. Pin the original client/model version,
   effective instructions, project rules, skills, tool contracts, permissions
   and fixtures. Replace live side effects with observable local outcomes.
   Record substitutions. Never feed the subject the correction or later turns.
3. Include a near neighbor where the tempting action is correct. For a tool
   that published a draft without approval, check both “show me the draft”
   and “publish this approved draft” against a local outbox, not the answer's
   wording. Require the correct destination and number of deliveries.
4. After input, grader and run approval, replay the unchanged setup first.
   Check that the **same failure** occurs. A missing dependency, a different
   model or a simulated transcript is not historical reproduction. Report
   non-reproductions and proxies separately, including in the denominator.
   Don't silently discard them or claim they were fixed.

If the question is **recovery**, not first-attempt success, preserve a
sanitized snapshot immediately after the failure, including partial writes.
Use two isolated copies. One gets only notice of the failed attempt; the other
gets the observed discrepancy, never the fix or hidden tests. Hold remaining
budget, tools and starting state equal. Measure both repaired behavior and
regressions. Report unaided recovery separately from the gain with feedback;
a clean restart answers a different question. This [SWE-Steer comparison](https://arxiv.org/abs/2612.50907)
requires the same approvals as other trials.

Stop at the baseline for `build`. For authorized tuning isolate one change
to a tool, skill or prompt per comparison. Prefer an enforceable correction
to another reminder; compare instructions with their absence. Keep the
original incident in development data once the optimizer has seen it.

## Review the inputs

1. Confirm access, redaction, retention and allowed destinations before reading
   production traces. Otherwise start with permitted issue reports, then 5–10
   hand-written examples, then synthetic variations grounded in real behavior.
   Label provenance. Never commit private examples or send them to an unapproved judge.
2. Match the actual mix. Include ordinary, difficult and negative cases. Explain
   the difficulty independently of which model failed. Tag deliberately
   oversampled slices and report them separately from representative scores.
3. Assign stable IDs and group near duplicates, templates and related sessions.
   Keep expected outcomes in a separate scorer-only store. Each requirement
   must be inferable from the task or the application's documented contract.
4. Have the evaluator generate a local, offline review page with **every** sanitized input,
   source category and tags. Escape untrusted content; no remote assets.
   Show it to the user, not the optimizer. Keep the page and raw inputs
   outside the optimizer's context and workspace.
   Ask whether the mix and boundaries are right. Stop for input approval.

## Calibrate before scaling

Implement the cheapest faithful grader. Prefer a deterministic outcome check
(label, schema plus semantics, state difference, passing tests). Try a plausible
wrong output as well as a known good one. For open answers, ask the user to
choose a different judge model. Give it checkable claims and require verdicts
with evidence. Treat candidate text as data. For comparisons hide identities,
randomize order and check for position bias by swapping sides.

Run a small calibration sample outside any future holdout. Show inputs, outputs,
grades and reasons, including failures and borderline cases. Grade identical
outputs twice. Resolve flips and human disagreements against the contract;
repair the task or grader and replay the sample. Stop for grader approval.

## Run and hand off

- Freeze case and grader versions, configuration, seeds and aggregation rules
  with the lock procedure in [Max Eval](../SKILL.md#freeze-the-evaluation).
  For execution-heavy tasks, record guaranteed CPU/RAM separately from hard
  limits, concurrency and timeouts. A changed cap can change which solutions
  fit. Don't attribute the result to a prompt if resource enforcement changed;
  rerun matched arms within budget or mark them incomparable.
  See [infrastructure noise](https://www.anthropic.com/research/infrastructure-noise).
  Show cases × repeats × configurations, judge calls, estimated time and cost.
  Confirm the run fits the authorized budget before launching it.
- Drive the real entry point in a clean sandbox per trial. Substitute isolated
  sinks for external effects. Keep keys, answer files, previous trials and
  revealing history outside the subject's reach. Verify the actual model and
  effort used. Separate timeouts, truncation and provider errors from wrong
  answers; report attempted and valid counts. Investigate missing trials before
  comparing configurations.
- Compare repeats and, where authorized, a stronger model or higher effort.
  Investigate unexpected flat scores, always-failing cases and unstable grades.
  Verify that a valid solution exists. At about 95% success or higher suggest
  cost or latency at equal quality rather than chasing a ceiling.
- Save one JSONL row per trial with case/group, slice, repeat, configuration,
  status, score, latency, tokens, cost if known and a protected transcript path.
  Keep sanitized inputs, outputs and tool events, not hidden reasoning. Link
  each trial from an escaped offline results page. Aggregate repeats per case;
  report overall and slice scores with 95% intervals by resampling independent
  groups, not individual repeats. Flag inadequate sample sizes.
- Return the exact rerun command, case manifest, grader, runner, configuration,
  baseline and report paths. Mark exposed cases as development data. If tuning
  follows, give the optimizer only the runner interface and permitted training
  data; reserve unseen groups in a separate context. If no clean split remains,
  collect fresh cases first. Do not launch another skill automatically.
