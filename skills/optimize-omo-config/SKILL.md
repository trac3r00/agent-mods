---
name: optimize-omo-config
description: "Inventory real OmO model access and draft evidence-backed routing proposals. Use when asked to optimize model routing. Not for first-run setup (onboarding)."
version: 1.2.0
---

# Optimize OmO configuration

`$optimize-omo-config` or `/skill:optimize-omo-config` uses Node >=24 and no
extra packages. Resolve paths from this skill's directory.

| The user wants | Run | Stop at |
| --- | --- | --- |
| To know which models they can really use | Capture the real host | Inventory with every unavailable or unknown candidate and its reason |
| Better routing | Inventory, compare and review | A validated proposal. Leave live configuration unchanged. |
| A reviewed proposal applied | Apply only the approved diff | Requires explicit authorization for that destination and the approval bound to the final digests |
| New quality measurements | Evaluation inside "Gather comparable evidence" | Requires an explicit bounded test budget |

Without evidence or budget, finish the inventory and return explicit gaps instead
of fabricated scores. If the user is away under `watcher`, record missing budget,
access or approval in plain text and keep going with independent inventory and
analysis rather than opening question tools.

"Routing", "a category" and "an agent" resolve to named records under
`categories.<name>` and `agents.<name>`, at the root of a config file or in its
`[native]` block (`[senpi]` when no `[native]` exists). A user file and project
files can each define them. Record names are schema-driven, not a closed list, so
take them from the installed host.

## Capture the real host

1. Identify the host, OmO/engine version, active config file and native block.
   Inspect the installed schema/resolver and the loaded categories and agents,
   custom entries included. Read `references/native-contract.md`; it's an
   observed contract, not authority over a different installed version. Never
   inspect credential stores, browser cookies, account identities or raw bearer
   tokens.
2. Inventory the native registry's complete `getAll()` catalog separately from
   `getAvailable()` when the host exposes them. The safe CLI catalog is
   `omo --offline --list-models` (`--list-models` is in the host's `docs/models.md`, not `omo --help`; confirm on the
   host before relying on its output). It includes unconfigured providers.
3. Check each configured provider with
   `omo auth check --provider PROVIDER --json --no-refresh`, then each relevant
   available model with `--model MODEL`. Don't use `--credentials`, print-key
   commands or OAuth refresh. Strip account names and other identities from
   retained records. Classify OAuth versus API key separately from subscription
   versus metered billing.
4. Set `modelStatus: unknown` unless a recent successful request for that exact
   model or an authoritative entitlement result establishes it. Check paid balance
   separately. Make no paid or quota-consuming probe without an explicit bounded
   test budget. Report every unavailable or unknown candidate with its reason, not
   just the winners.

5. Ask the installed resolver which routes the config produces. Write each config
   file as normalized JSON and the available models as `[{"provider", "id"}]`,
   then run:

   ```sh
   node scripts/routes.mjs --resolver HOST/plugin/runtime/category-coverage/index.js \
     --models models.json --config user.json --draft project.json
   ```

   List every config file in merge order: user file first (`{}` if there is
   none), then project files from farthest to nearest. Pass the one file you may
   edit as `--draft` and the rest as `--config`. Add `--profile NAME` if
   `OMO_PROFILE` is set. The files are staged in a temporary home with prompt text
   redacted; nothing live is read or written and no model is called. Exit 0 means
   the host reported no findings, 1 means review the findings, 2 is invalid input.

Each signal proves less than it looks like:

| Signal | Doesn't prove |
| --- | --- |
| Listed in the catalog | Access or model quality |
| Provider `ready`, or a credential-resolvable model | Model entitlement, balance or inference success |
| OAuth sign-in | Free usage |

Never invent provider/model IDs or silently substitute aliases.

## Gather comparable evidence

Read and use **ultimate-browsing** for official model capabilities,
context/output limits, pricing and relevant benchmark documentation. Keep origin
URLs, versions, retrieval dates and limitations. Don't infer capability from a
model name, marketing tier, another provider's alias or OAuth availability.

Create a local snapshot matching `references/snapshot.schema.json`. It's
normalized JSON, not a live JSONC file. Keep the existing configuration unchanged
as `existingConfig` (the `--draft` file) and copy the `effective` object from
`routes.mjs` into `nativeContract.effective`. List exactly the targets it reports.
Set `nativeContract.block` to where a target that nothing owns yet should go:
`root`, or the harness block the file already has. Snapshot
evidence must be real: the test fixtures are synthetic and **must never be used as
recommendations or capability evidence**.

For each target define one versioned `comparisonSet`: the same tasks, grading
rubric, tool conditions and cost basis for every candidate. Record measured
quality (0-100), trial count, reasoning effort (`effort`), strengths, weaknesses,
observed time, cost per run and source references. Two benchmarks aren't interchangeable just because both
report a percentage. Unknown weaknesses stay unknown. `local:` references must
resolve to an actual retained evidence ledger; the helper checks their shape, not
the truth of their contents.

Use existing comparable evidence first. With an authorized evaluation, freeze
tasks, inputs, grading, repetition count and budget before running any model. Use
native role/model execution so auth and fallback behavior are real, and record the
model that actually served each request: a fallback result isn't evidence for the
model originally requested. Collect failures as well as passes. No fixed sleeps or
timing-luck tests.

## Freeze policy, then compute

Agree on and keep one policy version: freshness windows, minimum trials and
quality, quality tolerance, billing modes, maximum per-run cost, and maximum chain
length (1-4 models, not a required minimum). Use fewer when fewer candidates
qualify; never pad the chain with an ineligible model. Don't change thresholds or
scores to justify a preferred winner. Reuse the same snapshot and policy for
repeated runs.

```sh
node <skill-dir>/scripts/plan.mjs /absolute/path/to/snapshot.json
node --test <skill-dir>/test/plan.test.mjs
```

The helper takes exactly one snapshot path (a regular file, at most 2 MiB), is
read-only and offline, and prints canonical JSON. It filters unknown, stale,
future-dated, incompatible, over-budget or incomparable evidence. At each fallback
position it takes the highest-quality band within the explicit tolerance, then the
lowest measured cost, then the incumbent at that position, then the highest score,
then the exact model reference in code-point order. So a quality loss inside the
tolerance is an explicit cost/stability tradeoff; set tolerance to zero when no
quality loss is acceptable.

| Exit | Meaning |
| --- | --- |
| 0 | A proposal for every target. **Not deployment or full native validation.** |
| 1 | Unresolved targets |
| 2 | Invalid input |

Output includes the normalized snapshot SHA-256, rankings, auth/billing classes,
evidence references, exclusions, per-target before/after values and the proposed
configuration. Equivalent inventory enumeration produces identical output; new
evidence may legitimately change it. Explain each changed assignment and which
evidence or policy input changed it. Never claim a universal best model.

Freshness is measured against the snapshot's `capturedAt`, not today's clock. An
old snapshot is replay evidence only: refresh access, balance and model-fact
checks before claiming current usability or preparing an application-ready draft.

Each recommendation's `route` separates what the host runs (`hostChain`) from the
file layer and scope that own the choice (`owner`) and the configured models with
their effort (`incumbents`). An accepted change is written where the owner is.
Retained models keep their alias; a different measured effort is written out as
`{model, reasoning}`. `changedTargets` is empty for a no-op.

Targets the planner can't edit safely are marked `needs-review` and left
unchanged, with their rankings still visible. `references/native-contract.md`
lists the reasons. Resolve those cases against the current host contract and
validate the resulting draft explicitly. Unrelated config and custom targets stay
unchanged.

## Validate and independently review

1. Run the helper twice and compare canonical output and snapshot hash. Run its
   tests, inspect the actual diff, and account for every requested role/category.
2. Run `routes.mjs` again with `proposedConfig` as the `--draft` file. Require exit
   0, or account for each finding, and check that every changed target's `runtime`
   starts with its selected chain. That covers model exclusions too. `plan.mjs`
   alone validates only its snapshot/routing contract, not every native config
   field. If the native validator can't be invoked safely, report exactly which
   validation is missing and keep the proposal unapproved.
3. Get an independent review: OmO's native `review-work` skill, or a reviewer child
   (`omo-native-gate-reviewer`) on a different model from the one that wrote the
   proposal. Give it the sanitized proposal, policy, evidence ledger, current
   contract and meaningful changes. Never pass account identities, tokens, private
   prompts or private knowledge sources. Reproduce findings locally before
   accepting or fixing them; a reviewer's verdict alone isn't evidence.
4. Bind successful checks, installed-host validation and the reviewer's
   **APPROVE** to the exact final snapshot and proposal digests.
   `REQUEST_CHANGES` or `INCONCLUSIVE` isn't approval. Failed, unavailable or
   superseded checks keep the proposal unapproved. Any later edit to the proposal,
   policy or supporting evidence invalidates affected results: rerun the relevant
   checks and review on the final revision. Repeated quota-consuming evaluation
   still needs the existing explicit budget.
5. Report the candidate list, selected chains, strengths and weaknesses,
   exclusions, cost/access assumptions, validation results, review evidence and
   unresolved cases. Make no readiness claim while a required gate is missing.

Preparing a proposal never writes live config, changes accounts, pins providers,
installs packages or restarts sessions. Applying a reviewed diff requires explicit
authorization for that destination.
