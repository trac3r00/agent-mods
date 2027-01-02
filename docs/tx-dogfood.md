# TX and swarm: 30-day routing replay

**Current behavior (separate from the historical replay below).** TX counts
bullets and numbered entries in a delivery request, ignoring quoted lines
and fenced examples. `policy.listItems` in `agent-mods/tx/last.json` is a
coverage hint, not a count of authorized edits or agents. Keep questions
as questions. A delegation draft of at most five jobs doesn't limit the
todo list. Match skills per task, reuse independent results and verify the
combined change. Mentioning a workflow doesn't authorize launching it.

For more than four entries TX skips the optional four-sentence model
rewrite and still looks up terms locally when the dictionary is on.
Classification still runs. To keep your own thinking level while retaining
routing, set `"thinking": false` in `agent-mods/tx.json` under the agent
directory. The intent draft is advice, not permission.

Window: 2026-11-27 17:44 UTC through 2026-12-27 17:44 UTC, ending before the
repair session. Baseline: `6256e20`, OmO 5.1.195. We read the main OmO/Senpi
session logs on each machine, not tool dumps, agent scratch or child transcripts.
Counts are per machine, not unique people or projects. Interactive and RPC user
turns are counted separately from tool results. No raw conversations ship here.

| Device | Sessions with user input | User turns | TX tags | TX tagged `deliver` | Expanded swarm turns |
| --- | ---: | ---: | ---: | ---: | ---: |
| cms-mbp | 260 | 1,333 | 149 | 67 | 8 |
| bob-mini | 243 | 1,708 | 88 | 36 | 6 |

## Observations vs. replay

* Of 237 historical TX tags, 76 predated the flow field. Of 103 tagged
  `deliver`, 27 listed `max-build`, 72 listed other skills only, and four
  listed none. A specialist alone can be right. A tag is not proof of execution.
* We replayed **225 reduced inputs** offline through the old and new input
  hooks, excluding seven resumes needing branch history and five without
  useful words. Each device retained only selected task words, connective
  phrases and punctuation; other text was masked. With the classifier
  unavailable, `max-build` was attached to 14 non-delivery turns before
  and none afterwards. The number routed to delivery also changed (73 to 86).
  Losing context can change intent. These counts do not measure accuracy.
* To isolate skill selection, a second pass held the recorded tier, delivery
  intent and recognized skill names fixed as classifier inputs. Excluding 17
  turns with observed workflow expansions left 86 cases. The old/new hooks
  included `max-build` on 18 → 30 of 56 cases on cms-mbp and 8 → 15 of 30 on
  bob-mini (26 → 45 total). The new architecture check was selected 20 times.
  Unknown skill names and modes were not reconstructed.
* In 14 expanded swarm turns, 13 worker records had model information.
  Eight matched the generated unit brief; all eight resolved to Luna Fast.
  Four other Luna Fast records and one `unspecified-high`/Opus record did
  **not** match it. The latter shows why checking only the plan is insufficient;
  it does not show that a `quick` fallback or a failed unit caused that dispatch.

## Repeatable checks

The original logs are not required. `test/tx-flow.test.ts` keeps short,
rewritten cases for Korean shorthand, UI vs. CLI, test-only vs. mixed work,
architecture, explicit skills, report-only requests and verification limits.
`test/usage-task-execution.test.ts` expands the actual skill and runs the
native `task` path up to the worker launcher, without contacting a model.

```sh
bun test --timeout 30000 ./test/tx*.test.ts ./test/swarm-routing.test.ts ./test/usage-task-*.test.ts
node --test skills/swarm/test/swarm.test.mjs
bun run unified-TLA --changed src/modules/tx/flow.ts src/modules/usage/task-routing.ts
```

This is dogfooding and regression coverage, not a blind evaluation of
model-generated code, architecture quality, cost or completion time.

## Current code, 2026-12-31

The numbers above are the replay of the window stated at the top; they were not
recomputed. The working tree (uncommitted, based on `6256e20`) decides as follows.

- [delivery.ts](../src/modules/tx/delivery.ts): explicit skill choices are kept.
  `max-build`, `max-fast` and `refactor` are removed from a model's picks unless
  the flow is `deliver`. No delivery brief for a quick tier, a named review or
  an already chosen specialist skill. Test-only work goes to `max-test`,
  performance-only work to `max-fast`, and a test-led repair does not add `max-build`.
- A heavy software delivery is briefed as `architecture`
  ([flow.ts](../src/modules/tx/flow.ts)); this is prompt text, not an enforced review.
- During an expanded swarm, [task-routing.ts](../src/modules/usage/task-routing.ts)
  blocks any `task` item that is not category `quick` or that sets `model` or
  `subagent_type`. It also blocks when the resolved quick chain is missing,
  includes a model [quick.mjs](../skills/swarm/scripts/quick.mjs) does not count
  as small, or is quota-blocked ([swarm.ts](../src/modules/usage/swarm.ts)).
  This covers the mismatch seen above for dispatch through `task`; it does not
  show which model served a request.

The three commands above were not run for this update. The reduced inputs and
the old/new hook replay driver are not in this repository, so the table cannot
be reproduced from a checkout. Related: [swarm workflow](../skills/swarm/SKILL.md),
[flow model](../formal/tx-flow.tla.ts),
[routing model](../formal/swarm-routing.tla.ts) (both without a mapped
[replay](unified-tla.md)), and the open routing task T05 in the
[verified autonomy plan](verified-autonomy-plan.md).
