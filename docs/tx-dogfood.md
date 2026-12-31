# TX and swarm: how to check a routing replay

The historical 30-day replay used reduced inputs and an old/new hook
driver that are not in this checkout. Do not present those results as a
measurement of this branch. The following checks use the available code.

1. Trace the request through [`tx/index.ts`](../src/modules/tx/index.ts).
   Separate the explicit skill from the classifier's route and the final
   transformed prompt. A planning or report-only request is not permission
   to implement a change.
2. Compare what [`flow.ts`](../src/modules/tx/flow.ts) allows with the
   [flow tests](../test/tx-flow.test.ts). Include a short go-ahead after a
   proposal and one after an unrelated answer. Only the first should
   continue that proposal.
3. Compare the [swarm procedure](../skills/swarm/SKILL.md) with the actual
   task records. A proposed category, a worker being dispatched and a
   model serving that request are different observations. Record an
   unknown model as unknown, not as the requested one.

From the repository root with the OmO host linked:

```sh
bun test ./test/tx-flow.test.ts ./test/tx.test.ts
node --test skills/swarm/test/swarm.test.mjs
```

The [flow model](../formal/tx-flow.tla.ts) has no mapped replay in the
[manifest](../formal/models.json). Run the tests separately. See the
[verification plan](verified-autonomy-plan.md) before comparing outcomes.
