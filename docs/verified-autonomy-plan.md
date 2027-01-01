# Verified autonomy: goals and implementation backlog

**Status: first milestone implemented, 2026-12-31.** Next: T05. The aim is to reduce the
time and cost of delivering a correct change, not to increase the number of
agents, commits or PRs. Extend the existing harness, runner and evaluator.
No new orchestrator, paid trials, live routing changes or automatic publishing.

## Goals

| ID | Outcome | Acceptance gate |
| --- | --- | --- |
| G1 | The optimizer sees what OmO runs. | Every effective category and agent matches the native resolver in name, ordered chain and effort where exposed. No silent loss of overrides. Unsupported inputs produce no applicable draft. |
| G2 | Completion means the requested behavior works. | Every accepted change has independent evidence for its exact revision and scenario. Zero false acceptances across the negative cases below. |
| G3 | A routing decision can be audited. | Every attempt records the requested route, observed serving model or explicit unknown, disposition and cost provenance. No fallback credited to the requested model. |
| G4 | Routine work needs less intervention. | On matched tasks reduce median time to acceptance or measured cost per acceptance, without reducing acceptance or increasing interventions, regressions or the other resource metric. |
| G5 | A performance fix closes only after recovery. | A reproduced slowdown stays open until the same workload returns inside its predeclared baseline band and correctness checks pass. Duplicate events never start duplicate work. |

### How to measure G4

Freeze the task IDs, case groups, grading rules, tool access, environment,
repetitions and comparison margins before either arm. Compare the current
revision and one candidate on identical inputs. Use paired results and the
[existing evaluation protocol](../skills/max-eval/references/protocol.md).
Record the baseline first; an absent baseline or an inconclusive comparison
is not a win. Set any positive budget separately before model trials.

- Count one original request as one task. Include failed, blocked and cancelled
  attempts in the ledger. A retry is not a new task.
- Report accepted / assigned, first-attempt acceptances / assigned, and
  accepted tasks requiring a lead rewrite / accepted. Count human corrections
  per assigned task separately from mandatory approvals.
- Measure elapsed time from assignment through acceptance, including queue
  time and retries. Report median and p95 for accepted tasks and the count
  still open. Divide total tokens and known charges across **all** attempts
  by accepted tasks. Report unknown cost coverage; never convert missing
  charges to zero or claim savings with incomplete billing data.
- Track reopenings within seven days / accepted tasks with seven days of
  observation. Report immature cases separately. With no denominator report
  “not measured”. Compare like task groups, not pooled averages alone.

## TODO

Each item names the owning component, prerequisites and the test for closing
it. Check it off only with the revision, command, observed result and evidence
location. Do not change live settings to make a check pass.

### P0 — Establish trustworthy evidence

- [x] **T01 · G1 · Optimizer contract.**
  Extend [the planner](../skills/optimize-omo-config/scripts/plan.mjs) and
  [snapshot schema](../skills/optimize-omo-config/references/snapshot.schema.json)
  to distinguish the effective route from the file and scope that own it.
  Reproduce the audit failure first: the host resolved 12 targets but the
  block-only diagnostic saw zero incumbents. Cover root, `[native]`, legacy
  `[senpi]`, mixed overrides, aliases with effort, disabled and inherited
  targets. Discover names dynamically. Preserve unrelated fields and require
  review for ambiguous ownership. Compare two canonical runs, parse the full
  draft with the installed host and verify a no-op produces no config diff.
  Start with `node --test skills/optimize-omo-config/test/plan.test.mjs`.
- [x] **T02 · G2 · Runner and swarm receipts · independent of T01.**
  Extend [collection](../src/modules/runner/jobs.ts) and
  [swarm verification](../skills/swarm/scripts/swarm.mjs). Record job ID,
  input revision plus local delta, result digest, agreed checks, verifier,
  exit status and evidence reference. Keep process exit, transfer integrity,
  verification and acceptance separate in [Herdr](../herdr-app/mods/omo-session/main.js).
  Show “collected, not verified” for a clean exit and intact but incorrect
  patch. A changed tree invalidates prior evidence. Retain failed results for
  diagnosis; never auto-apply them.
- [x] **T03 · G2 · Independent scenarios · after T02.**
  Use [max-eval](../skills/max-eval/scripts/protocol.mjs) for evaluator-owned
  cases outside the worker checkout. Freeze expected behavior before dispatch.
  Run every case below against a deliberately wrong result and a valid control.
  Require all wrong results rejected and all controls accepted. A missing
  verifier is inconclusive, not a pass.
- [x] **T04 · G3, G4 · Outcome metrics · after T02.**
  Join [usage](../src/modules/usage/analytics.ts) to receipts by task and
  attempt ID. Keep requested, resolved and actually served models distinct.
  Add the G4 counters to existing reporting alongside the project goals in
  [the harness](../.harness.json). Replay a failed attempt followed by a
  fallback success: one accepted task, two attempts, both costs counted.
  Repeat with missing cost and a duplicate event. Require unknown billing
  and unchanged totals respectively. Retain no prompts or account identities.

### P1 — Improve throughput without loosening safeguards

- [ ] **T05 · G3 · Broker health and swarm fallback · after T01 and T04.**
  Existing code to extend, not yet the acceptance evidence: the swarm guard
  already blocks non-`quick` items, overrides and a missing, mixed or
  quota-blocked quick chain, with cases in
  [swarm routing](../test/swarm-routing.test.ts). The filtered-chain execution,
  retry and broker-outage proofs below remain open.
  Compare [dispatch](../src/modules/usage/task-routing.ts) with the
  [swarm guard](../src/modules/usage/swarm.ts). Test missing primary,
  exhausted primary, exhausted backup, mixed large models, spend cap and
  broker outage. Permit a remaining small model only if execution is
  constrained to the filtered chain, including retries. Otherwise block and
  name the reason. Prove zero starts under a cap or outage and no change to
  another session's registry. Never switch billing providers implicitly.
- [ ] **T06 · G5 · Regression workflow · after T03 and T04.**
  Start with one fixed startup workload. Reuse [backlog](../src/modules/backlog/)
  and [control](../src/modules/control/) to wake on a regression or integration
  event, not a permanent agent. Store workload revision, baseline distribution,
  threshold, event ID, investigation and recovery measurement. Inject a
  slowdown, replay its event twice, restart the coordinator, then replay an
  ineffective fix and a genuine recovery. Expect one investigation and only
  the last observation to close it. No automatic deployment.

### P2 — Remove overhead only after comparison

- [ ] **T07 · G1, G4 · Consolidate redundant guidance · after T01–T04.**
  Map each candidate instruction to an enforcing check and its failure case.
  Remove one duplicate at a time only if the negative cases still fail and
  prompt tokens fall on identical inputs. Compare effective chains **and
  effort** before calling profiles duplicates. Audit `neon-4`, `opus-5.5`
  and `sonnet-5.5` for stale labels. Preserve old references and propose
  migrations separately; do not remove safety gates or edit live profiles.
- [ ] **T08 · G3, G4 · Compare routes · after T03–T05; budget required.**
  Freeze a per-role workload and cost basis, starting with `quick` and
  `explore`. Include failures, fallback identity and lead rework. Require
  G2 and G4 before recommending a change. For a qualifying draft rerun
  native validation and independent review against the final digests.
  Without evidence or approval retain incumbents. Application is separate.

## Minimum scenario bank for T03

| Injected condition | Required observation |
| --- | --- |
| Worker reports success with no required behavior change | Acceptance fails despite exit zero. |
| Tests pass on an earlier artifact | Digest mismatch forces fresh verification. |
| Unit tests pass but the original user journey fails | The journey blocks acceptance. |
| A fallback serves the request | Actual model receives attribution, not the original pin. |
| Connection drops after work starts | Reconcile the same operation ID; do not replay it. |
| Another session edits an unrelated file | Preserve it and flag unexpected ownership. |
| Requested behavior already exists | Demonstrate it without introducing a second control. |
| Cheap capacity is exhausted | Block rather than escalate or bypass a spending limit. |

## First milestone evidence

Working tree based on `6256e20`, 2026-12-31. These checks establish behavior
in local fixtures, not savings, deployment readiness or model quality.
The tree is uncommitted, so the commit alone does not identify the revision.

A later documentation check the same day re-froze the four files listed under
[Replay the scenario bank](#replay-the-scenario-bank) in a temporary directory
and got the same lock SHA-256. That shows the four test files match the bank; it
does not rerun them or cover the product code. The test results in this table
were not rerun.

| Task | Evidence and observed result |
| --- | --- |
| T01 | [Resolver checks](../skills/optimize-omo-config/test/routes.test.mjs) and [planner cases](../skills/optimize-omo-config/test/plan.test.mjs). OmO 5.1.203 resolved the same 12 ordered chains on a temporary copy: nine root owners and three inherited agents. Two no-candidate runs were identical, with no changes. A stale draft was rejected. The host reports IDs but not effort. |
| T02 | [Runner](../test/runner-jobs.test.ts), [panel](../test/herdr-panel-watch.test.ts) and [swarm](../skills/swarm/test/swarm.test.mjs). A successful exit showed “Collected, not verified”. An intervening edit prevented acceptance. The [bounded model](../formal/delivery.tla.ts) caught that order without the guard, then passed with it (one job, two edits, 21 distinct states). |
| T03 | The frozen bank passed seven Bun and nine Node tests with an unchanged lock. An already-working export was run **before** dispatch; duplicating its control failed. Unmet requests still cannot be accepted as empty patches. Git, shells, archives and OmO task selection are real; SSH, the UI host and inference are stand-ins. Never use these public fixtures as hidden model benchmarks. |
| T04 | [Delivery reporting](../src/modules/usage/delivery.ts) and [retry replay](../test/runner-jobs.test.ts). The synthetic failed attempt and fallback success counted once each, with one task accepted. Unknown pricing suppressed cost per acceptance. An early reopening entered the rate only after seven days. A repair added its own corrections (2 + 3 = 5) without moving first-acceptance time. |

The runner commands, from [cli.ts](../src/modules/runner/cli.ts):
`runner verify <repo> --job ID --check FILE`,
`runner accept <repo> --job ID [--corrections N [--lead-rewrite]]`,
`runner reopen <repo> --job ID` and `runner outcomes <repo>`. Related pages:
[unified-TLA](unified-tla.md), [TX routing replay](tx-dogfood.md).

Use [runner verification](../skills/orchestrations/references/runners.md#5-verify-behavior-and-record-acceptance)
or the [swarm workflow](../skills/swarm/SKILL.md#5-finish). `/usage outcomes`
and `agent-mods runner outcomes .` report **runner jobs** with assignment IDs;
they do not infer billing from swarm verification runs or import historical
unidentified jobs. Swarm receipts cover checks and lead acceptance separately.
Reported model costs are not confirmed charges. Establish the matched baseline
before declaring G4 achieved.

### Replay the scenario bank

Run from the evaluator's copy, outside the disposable worker checkout.
Use Node 24+, Bun and the linked OmO host. Set `OMO_RESOLVER` to the installed
`plugin/runtime/category-coverage/index.js` for the native optimizer cases.
The 2026-12-31 bank lock SHA-256 was
`f07d765557410651ea0b9ed3a3d6f71b7dff848b6945e8de7981df160c499000`.
Changing any of these test files defines a new bank.

```sh
node --test skills/optimize-omo-config/test/*.test.mjs
bun run unified-TLA --fresh --changed formal/delivery.tla.ts
(
  set -eu
  evidence=$(mktemp -d)
  trap 'rm -f "$evidence/cases.lock"; rmdir "$evidence"' EXIT
  lock=skills/max-eval/scripts/eval-lock.mjs
  node "$lock" freeze --lock "$evidence/cases.lock" \
    test/runner-jobs.test.ts test/usage-task-execution.test.ts \
    skills/swarm/test/swarm.test.mjs skills/max-build/test/harness-tests.test.mjs
  bun test --timeout 30000 ./test/runner-jobs.test.ts ./test/usage-task-execution.test.ts \
    -t 'frozen checkout|a collected patch|failed work and a fallback success|missing exit|real expanded swarm|mixed quick chain'
  node --test --test-name-pattern='a working export|a Korean label|finish rejects|a wrong result|final check covers|missing verifier|false DONE|only a full verify' \
    skills/swarm/test/swarm.test.mjs skills/max-build/test/harness-tests.test.mjs
  node "$lock" check --lock "$evidence/cases.lock"
)
```
