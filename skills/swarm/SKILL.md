---
name: swarm
description: "This model plans and judges; quick workers run independent parts and retries. Use only as $swarm <task> or /swarm <task>. Not for dependency graphs (mass-ulw)."
disable-model-invocation: true
metadata:
  version: "0.2.0"
  status: "grader calibrated; not yet compared with a run without the skill"
---

# Swarm

You are the lead. You make every decision; small models only carry out steps
you could already write down. In agent-mods' first trial, two broad audits given
to a small model came back with no confirmed finding, so breadth is your job.

`<skill-dir>` is this folder. Keep the run in `.omo/swarm/<slug>/`.
If the task is empty, ask for it and stop.

## 1. Decide before splitting

Read the entry point, one caller and the tests yourself. If the project has
`.harness.json`, its goals and `avoid` list are the direction. Settle names,
data shapes, error behavior and which existing helper to use. Write those as
`direction`. A worker that has to choose between them will guess.

Do it yourself when the task has fewer than two independent parts, when
every part touches the same file, or when the steps depend on something only
running the code will show. Say so in one line and finish the task normally.

## 2. Write the plan

`.omo/swarm/<slug>/plan.json`:

```json
{
  "goal": "what is true for the user afterwards",
  "direction": ["one settled decision per line"],
  "finalCheck": "command that fails if the combined result is wrong",
  "units": [{
    "id": "parse-dates",
    "goal": "one result",
    "files": ["src/dates.ts"],
    "read": ["src/types.ts", "test/dates.test.ts"],
    "steps": ["exact step with names and values"],
    "check": "bun test test/dates.test.ts",
    "category": "quick",
    "dependsOn": []
  }]
}
```

Write the failing test for a unit yourself and leave it out of that unit's
`files`. A worker that writes both the code and its only test can agree with
itself. Then run:

```sh
node <skill-dir>/scripts/swarm.mjs start .omo/swarm/<slug>/plan.json
```

It rejects shared files, units wider than three files or seven steps, checks
that cannot fail and lanes that are not small. It also records the tree, so
run it before any worker. Fix the plan, not the limits. After the start the
plan is fixed: `verify` fails if it changed. A check that turns out wrong needs a
new plan in a new folder for the units still open.
The start record and receipts are kept in the OmO home
(`$OMO_HOME/swarm-receipts`, default `~/.omo`), not in the project, so use the
same `OMO_HOME` for every command of a run. A run started by an older script has
its `start.json` beside the plan and needs a new plan folder.

## 3. Spawn a wave

Use the IDs printed for the first wave. Repeat `--unit` for each ready unit:

```sh
node <skill-dir>/scripts/swarm.mjs batch .omo/swarm/<slug>/plan.json --unit <id> --unit <id>
```

This prints the input for one background `task` call, not a receipt. Submit
that JSON unchanged. Every worker, including a replacement, uses `quick`.
Do not hand-pick a category, pin a model, or use a different agent. `brief`
is for inspecting a prompt, not for bypassing the batch check.

Before each batch the script reads `quick` from the OmO home config and checks
every fallback for Luna Fast, Haiku, Flash, Mini or Nano. If the chain is
unknown, unavailable or includes another family, report the blocker and do
not spawn. Do not change the user's settings. Check actual models on completion:
if the host selected a different family, stop further dispatch and report it.
Start the next wave only after this one verifies. Do not poll.

## 4. Verify each wave

```sh
node <skill-dir>/scripts/swarm.mjs verify .omo/swarm/<slug>/plan.json --unit <id> --unit <id>
```

`DONE` is a claim. This runs the checks again and reports edits nobody owns.
It also fails when a check leaves the tree different from how it found it, so
have checks write only to ignored paths.
Then read the diff of every unit for what a check cannot see: a wrong
assumption, a copied helper, a special case for the test.

| Result | Next |
| --- | --- |
| Failed once | `task_send` the failing output to the same worker |
| Failed twice | Review the failure yourself. If mechanical, generate a fresh `batch` for that unit alone, once. |
| Failed again, `BLOCKED`, or needs a decision | Settle it as lead and verify the result. Never escalate a worker. |
| Edited a file nobody owns | find out why, then restore only that worker's edit |

## 5. Finish

Run `verify` without `--unit`: it repeats every check and runs `finalCheck`.
Exit 0 is required. Then use the product once as its user would.
Only this full run writes a receipt. Passing it is not acceptance: once you have
read the diff and used the product, accept it yourself and confirm:

```sh
node <skill-dir>/scripts/swarm.mjs accept .omo/swarm/<slug>/plan.json
node <skill-dir>/scripts/swarm.mjs status .omo/swarm/<slug>/plan.json
```

`status` prints `{"state", "reason", "receipt"}` and exits 0 only for
`accepted`. The other states are `started`, `running` (or interrupted),
`failed`, `inconclusive` (a check command could not run), `revoked` (a later
`--unit` run failed), `stale` and `verified`. Evidence is stale whenever the
plan, `swarm.mjs`, HEAD, the index, or any tracked or untracked file or its mode
differs from what was verified. Ignored files and `.omo/` are not covered.

Each receipt records the plan's path and digest, the starting HEAD and local
changes, the verified digest and changed paths, the verifier's digest, and each
check's exit status. It holds no commands, output or prompts. Failed receipts
are kept beside later ones.

Report the result, which units needed a retry or your own hands, the models
that ran, and anything not checked. Do not commit, push or open a PR unless the
user asked for it.

For real ordering between many units use the native `mass-ulw` skill. For
work on other machines or in visible panes use `orchestrations`.
