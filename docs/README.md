# Documentation map

Start with the **host and operation**, not a matching filename. The
[checkout launcher](../agent-mods) installs or updates adapters.
[`agent-mods.mjs`](../agent-mods.mjs) detects them and forwards commands.
OmO and Claude Code do not share an installation record, runner file or
session-transfer format. Paths in the tables below are relative to the
repository root.

## Install, diagnose or recover

| I need to… | Read first | What decides the result |
| --- | --- | --- |
| Install one adapter or both | [Checkout instructions](../README.md#start-from-a-checkout) | `./agent-mods status` reports registered adapters. `none` is normal before installation. `./agent-mods doctor --json` also checks prerequisites. |
| Use OmO without Claude Code | [Standalone install](../README.md#install), [update](../README.md#update), [uninstall](../README.md#uninstall) | `install.sh` chooses the target; `src/modules/setup.ts` registers it. Check `agent-mods status --offline` before changing a second copy. |
| Use Claude Code or continue an OmO session | [Claude guide](../claude/README.md) | Start with `agent-mods claude status`. Review the source and destination before copying sessions, memory or settings. |
| Stay local or add a trusted worker | [Runner setup and recovery](runners.md) | No hosts disables OmO's runner module. Registration, reachability and job acceptance are three different results. |
| Share context between trusted computers | [Private sync](sync.md) | `src/modules/sync/context.ts` validates the scope. `sync status` reads cached state, not the server. |
| Open the right file or localhost URL | [Herdr link routing](herdr-links.md) | The clicked terminal and its transport decide the origin. A snapshot is not an editable remote file. |
| Report a problem safely | [Security](../SECURITY.md), [troubleshooting](../README.md#troubleshooting) | Identify the adapter, add-on and engine versions. Remove credentials, private paths, launch URLs and session contents. |

## Change a feature

For OmO, start at [`bin/agent-mods.ts`](../bin/agent-mods.ts) for a CLI command
or [`src/index.ts`](../src/index.ts) for a session. Check
[`registry.ts`](../src/modules/registry.ts) before assuming a module loaded.
A command can be available to diagnose a feature that is off in a session.

| Question | Guide | Source or check |
| --- | --- | --- |
| Which engine versions have evidence? | [Compatibility](compatibility.md), [runtime repairs](runtime-repairs.md) | `scripts/version-catalog.ts` generates the table. A matching version does not prove a repair was applied. |
| Why did the provider or bill change? | [Anthropic accounts and billing](anthropic-api-native.md) | `src/modules/usage/subscription-fallback.ts` chooses between providers. Native account rotation is a separate decision. |
| Why is a model missing? | [Model blacklist](model-blacklist.md) | Compare the native catalog and local filtering before editing a provider. |
| Which provider-specific settings apply? | [Daybreak](daybreak.md), [Gemini](gemini.md) | Check `src/modules/daybreak/` or `src/modules/gemini/` and the active model. |
| What handles a media operation? | [Media](media.md) | Match the operation, provider and output path in `src/modules/media/` before retrying. |
| Which prompt or final-answer check ran? | [Intelligence](intelligence.md), [TX behavior](../README.md#modules) | Compare `src/modules/intelligence/` and `src/modules/tx/`. A routing decision is not evidence that a task completed. |
| Where should temporary output go? | [Temporary artifacts](temporary-artifacts.md) | Check the `artifacts` module and distinguish a deliverable from disposable inputs. |
| Which skill owns a request? | [Routing catalog](skills.md), [custom skills](custom-skills.md) | Compare `skills/groups.json`, the skill's `SKILL.md` and its mode files. See the [OmO](../skills/eli10/README.md) and [Claude](../claude/skills/eli10/README.md) copies of one skill. |
| Can an OmO feature move to Claude? | [Porting guide](../claude/docs/porting.md) | Verify the Claude entry point and its own tests. Similar skill names do not imply identical host tools. |

## Verify and release

1. Pick a [focused check](../CONTRIBUTING.md#choose-the-narrowest-check-first)
   and a failure case. Check which commands need a linked engine, a network
   connection or another machine before running them.
2. For order-sensitive changes, use the [bounded verification guide](unified-tla.md)
   and [model index](../formal/models.json). A skipped model is not a pass
   for that behavior. Replay relevant cases against the real implementation.
3. For behavior measurements, distinguish the [intelligence benchmark](../bench/intelligence-principles.md)
   from the [skill benchmark](../bench/skills/README.md). Files inside
   `bench/skills/exec/` can be intentionally wrong inputs or reference
   answers. They are not project setup instructions.
4. Before packaging, read [releasing](releasing.md) and the [changelog](../CHANGELOG.md).
   A committed release tree and a dirty checkout can contain different code.
   Do not hand-edit generated compatibility tables or update fingerprints
   to hide a mismatch.

## Plans and evidence, not setup instructions

| Record | How to use it |
| --- | --- |
| [Provider removal](anthropic-native-provider-plan.md) | Historical scope. For current fallback rules use the billing guide above. |
| [Blacklist plan](model-blacklist-plan.md), [QA](model-blacklist-qa.md), [upstream proposal](senpi-model-blacklist-issue.md) | Separate the original requirement, observations at the time and proposed upstream API. |
| [Skill merge](skill-merge-2026-12.md), [prompt measurements](prompt-footprint.md), [TX dogfood](tx-dogfood.md) | Dated decisions and measurements. Compare the input set, model and revision before quoting a number. |
| [Verified autonomy plan](verified-autonomy-plan.md) | Open work and acceptance criteria, not a declaration that they all shipped. |
| Model [wave 2](unified-tla-wave2.md), [wave 3](unified-tla-wave3.md); product [wave 2](unified-tla-products-wave2.md), [wave 3](unified-tla-products-wave3.md) | Recorded bounds, cases and external prerequisites. Check today's model and replay mapping first. |
| [Repair provenance](../src/modules/repair/recipes/PROVENANCE.md), [qualification report](../test/repair-recipes/REPORT.md) | Compare exact engine builds, recipe inputs and tested scope; do not generalize a pass to another release. |
| Herdr [spike](../herdr-app/tools/omo-files-spike-report.md) and [integration report](../herdr-app/tools/omo-files-link-handler-report.md) | Earlier experiments. Use the current routing guide for today's handler and limits. |

Some working copies also contain `fleet-health-2026-12-27.html`,
`fleet-repair-2026-12-27.html` and `tern-vs-herdr.html` under `docs/`.
These are snapshots, not live inventory or permission to use a machine.
Licensing and attribution are in [third-party notices](../THIRD-PARTY-NOTICES.md)
and the [repair notices](../src/modules/repair/THIRD_PARTY_NOTICES.md).
