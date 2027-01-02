# Test and CI evidence review

An audit is read-only. Use the project's existing runner and approved
records. Do not switch frameworks, enable hooks, change workflows, delete
tests, trigger remote runs or buy capacity. Report missing history explicitly.

## Which tests would we miss?

1. For a fixed revision and workload, separate local suite time, queue time,
   CI wall time and billed runner time. Record failure counts and denominators.
   Look back 30 days by default at available PR failures and local runs.
   Distinguish a caught regression from an infrastructure outage. A retry on
   changed code is not evidence of flakiness.
2. Protect tests that exposed real faults. Link the failing revision and fix
   where possible. Include contract, platform and recovery tests even if
   they have never failed in this window. Missing history does not mean low
   value. For suspected flakes compare repeated runs on matching inputs,
   seeds and environments. Prefer existing runs; agree on a repeat budget
   before new runs. Report observations such as 2 failures in 10 attempts,
   not a claim that zero failures proves stability.
3. Classify the requested inventory as **keep**, **trim** or **removal
   candidate**. Look for assertions that cannot fail, mock echoes, framework
   checks, type-only restatements, obsolete negative checks and duplicated
   coverage. For each candidate name the contract, plausible fault and
   surviving test. In a permitted throwaway copy, replay a past fault or
   break the behavior. The keeper must fail for that reason. If the candidate
   alone catches it, keep it. Without proof, mark the decision unresolved.
   Coverage and line count are not proof of redundancy.

## What actually shortens the wait?

Trace dependencies from push to the last required check. Compare cold and warm
runs with the same checks, runner class and workload. A faster non-blocking job
may save compute without moving the critical path. Check setup, cache reuse,
early cheap checks, path selection, superseded runs and shard imbalance before
considering faster hardware. Include failure paths, required checks and shared
capacity limits. Compare providers only on paper unless separately approved.

Report each option with current and proposed wall time, percent reduction,
30-day billed time and cost, confidence, risk and what could regress.
For example, 100 runs with two parallel 5-minute jobs take 500 wall-minutes
but use 1,000 runner-minutes excluding setup. Cutting just one job to 3 minutes
saves 200 runner-minutes and **zero** wall-minutes. Apply billing granularity,
rates and included capacity before quoting money. Unknown rates stay unknown.
Rank by the requested outcome, then lower risk. Label estimates and do not
count overlapping savings twice. A 2x or 4x target isn't a measured result.

Sources: [Theo on tests](https://x.com/theo/status/2136193767246094538)
and [CI](https://x.com/theo/status/2136193768747589704).
