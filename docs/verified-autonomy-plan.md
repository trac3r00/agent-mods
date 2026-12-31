# Verified autonomy: evidence and remaining work

This is a verification plan, not a release claim. The local CLI supports
[setup and collection](runners.md), not separate `runner verify`, `accept`,
`reopen` or `outcomes` commands. Check `omo-mods runner help` on the exact
revision under test before using a procedure from another checkout.

## What to verify

| Boundary | Check | What is still unproven |
| --- | --- | --- |
| Registration | [First registration](../test/runner-onboarding.test.ts) and the [Claude wizard](../claude/test/runner.test.ts) | Creating a file does not establish connectivity. |
| Collection | [Job cases](../test/runner-jobs.test.ts) and the [runner procedure](../skills/orchestrations/references/runners.md) | An exit code and returned files do not prove the requested behavior. |
| Routing | [TX and swarm checks](tx-dogfood.md) | A planned fallback does not prove which model handled a task. |
| Acceptance | Compare the integrated result against the requested behavior and a failing input on the same revision. | A worker's summary is not independent evidence. |

## Replay a scenario bank

Use a separate evaluator checkout. Choose the relevant scenarios before
changing the implementation. The [lock tool](../skills/max-eval/scripts/eval-lock.mjs)
can freeze their inputs. For example, in a disposable directory outside
the checkout, reserve a new path for `LOCK` and run from the repository root:

```sh
node skills/max-eval/scripts/eval-lock.mjs freeze --lock "$LOCK" \
  test/runner-jobs.test.ts test/usage-task-execution.test.ts \
  skills/swarm/test/swarm.test.mjs skills/max-build/test/harness-tests.test.mjs
bun test --timeout 30000 ./test/runner-jobs.test.ts ./test/usage-task-execution.test.ts
node --test skills/swarm/test/swarm.test.mjs skills/max-build/test/harness-tests.test.mjs
node skills/max-eval/scripts/eval-lock.mjs check --lock "$LOCK"
```

An unchanged lock proves only that the scenario inputs match. Keep the
revision and test results with it. For [bounded checks](unified-tla.md),
record the exact model, bounds and replay status as separate evidence.
Before claiming fewer interventions or lower cost, compare matched tasks
and include retries and unsuccessful attempts. Missing prices are unknown,
not zero. Broker health and fallback behavior still require their own
checks; neither follows from a local fixture pass.
