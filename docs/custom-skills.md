# agent-mods custom skills

The 22 skills agent-mods bundles for OmO, under `skills/`. The installer copies them into
`~/.agents/skills`, where `/skills` lists them as **Custom**. OmO's own skills (`browser`,
`github`, `git`, `ulw-*`, `review-work`, `visual-qa`, ...) are not part of this list.

The package keeps the name `agent-mods`; its source today is the
[agent-mods](https://github.com/trac3r00/agent-mods) repository. Claude Code gets its own set from
[claude/skills](../claude/skills), invoked as `/mods:<name>`, with some different invocation settings; see
[the porting rules](../claude/docs/porting.md). This page describes the OmO set only.

- **Routing and boundaries:** [skills.md](skills.md) says which skill a request belongs to and
  what each one is not for.
- **Benches:** [bench/skills/README.md](../bench/skills/README.md) explains how routing and
  results are measured.
- **Merge data:** [skill-merge-2026-12.md](skill-merge-2026-12.md) compares the 26-skill set
  with this one.
- **Choosing for you:** write `TX` in a message and the `tx` module picks the skill, mode and
  depth (README, "tx: the TX keyword").

**Mode:** *auto* means OmO may choose the skill from an ordinary request. *explicit* means it runs
only when you type `$<skill>`. A skill's mode is the first word after its name, for example
`$max-build prompt <task>` (`sol loop`, a `max-qa` mode, is two words). `/swarm` is the same as `$swarm`.
The versions below come from each `SKILL.md` frontmatter; recheck them when a skill changes.

**Bench:** *routing* means [routing-cases.json](../bench/skills/routing-cases.json) checks that
requests reach the skill. *executed* means `bench/skills/exec/` grades the work done with it. A
dash means the skill has no bench yet.

## Build, test and QA

| Skill | Version | Mode | What it does | Bench |
| --- | --- | --- | --- | --- |
| [`max-build`](../skills/max-build/SKILL.md) | 2.20.0 | auto | Verifies [journeys and handoff](../skills/max-build/references/delivery.md). Modes: `prompt` (Q's prompt; `preview` prints only; `ask` tailors 27 cards in [Korean](../skills/max-build/references/prompt-cards.md), [English](../skills/max-build/references/prompt-cards-en.md) or both, [maintenance prompts](../skills/max-build/references/maintenance.md) or [field notes](../skills/max-build/references/field-notes.md)), `master` (rework a project from past prompts), `harness` (check a change against `.harness.json`, tests and first-day questions). | routing + executed; delivery checker tested offline, new prompts unbenchmarked |
| [`max-qa`](../skills/max-qa/SKILL.md) | 2.6.0 | auto | Inspects by default, including setup, recovery and live readback. `council` and `sol loop` run reviews in rounds. Modes: `dft` (dogfooding, including unintended changes), `loe` (acceptance criteria), `preflight` (release script), `checklist` (gaps and authorized repairs), `anti-bs` (answer audit). | routing + executed (all 5 modes; `council` is calibrated, no agent run yet) |
| [`max-test`](../skills/max-test/SKILL.md) | 1.10.0 | auto | Runs existing tests without edits, preserves earlier consumer checks, distinguishes setup failures from coverage gaps, audits CI cost and checks new tests against realistic faults. Looks npm dependencies up in the TLA-ts bug index. Modes: `dogfood` (replay a reported problem, vary its circumstances and explain missed defects), `fdd` (generated inputs), `bugs` (property tests and historical detection coverage), `ci-test-rebuild` (slow tests and CI). | routing + executed (`dogfood` is calibrated, no agent run yet) |
| [`max-fast`](../skills/max-fast/SKILL.md) | 1.8.0 | auto | Measures user operations against reproducible baselines and release budgets. Diagnosis includes resource bottlenecks, cost and overlapping tool waits. Mode `stretch` distinguishes conditional speed limits from hard ceilings and reports branches separately from lines for code cuts. | routing + executed (`stretch`, speed only) |
| [`max-eval`](../skills/max-eval/SKILL.md) | 1.8.0 | explicit | `build` measures a baseline, separating first attempts from recovery with and without feedback. `tune` improves against an existing evaluation, and an improvement goal combines them. Report critical cohort regressions separately. [Offline evaluator](../skills/max-eval/references/protocol.md) checks split leakage, budgets, paired gains and sealed confirmation. | executed bench available (decision only) |

## Planning, delegation and project context

| Skill | Version | Mode | What it does | Bench |
| --- | --- | --- | --- | --- |
| [`orchestrations`](../skills/orchestrations/SKILL.md) | 1.1.2 | auto | `$orchestrations <task>`: a big model only plans and judges while child OmO sessions do every job. Remote runner work (dispatch, collection, pool setup; formerly `omo-runner`) selects it automatically. | routing + executed |
| [`swarm`](../skills/swarm/SKILL.md) | 0.2.0 | explicit | `/swarm <task>`: the lead decides and verifies. The script checks the full `quick` chain and generates a background batch, including for retries. | executed bench available (decision only) |
| [`watcher`](../skills/watcher/SKILL.md) | 2.4.0 | auto | Supervises delegated OmO work while you are away. Reconciles interrupted jobs before retries. Fixes ship as PRs with CI watched; destructive, publishing and merge decisions wait for you. | routing |
| [`reorient`](../skills/reorient/SKILL.md) | 0.2.0 | auto | Recovers project context from memory, sessions, Git and PRs into one journal. "Catch me up" says whether an old thread is still needed. | routing |
| [`init`](../skills/init/SKILL.md) | 1.5.0 | auto | Writes project docs. Modes: `rules` (Rules.md), `readme`, `readme-overhaul`, `skill` (author from examples or recurring corrections, or audit an inventory), `verify` (a project skill that checks changes by running the product). | routing + executed (`readme`, `skill`; `verify` is calibrated, no agent run yet; `rules`/`readme-overhaul` incomplete in print mode) |
| [`skill-refresh`](../skills/skill-refresh/SKILL.md) | 1.2.0 | explicit | `$skill-refresh` rereads saved sources including numbered Threads series (90 days of discovery, one year for new targets, all-time topic searches). `deep` traces prior work and counterexamples. Name one skill to focus edits. `discover` and `검토만` are read-only. | Offline [queue and receipt checks](../skills/skill-refresh/references/coverage.md); no model bench |

## Agents, sessions and Herdr

| Skill | Version | Mode | What it does | Bench |
| --- | --- | --- | --- | --- |
| [`herdr`](../skills/herdr/SKILL.md) | 1.5.0 | auto | Drives Herdr, `hc`, Herdr.app and Doriterm panes and agents. Lists running coding-agent processes. | routing; executed bench files in `bench/skills/exec/herdr/` |
| [`session-continuity`](../skills/session-continuity/SKILL.md) | 1.1.0 | auto | Opens an OmO desktop thread in a CLI, or creates, lists and resumes Herdr task checkouts. | routing |
| [`optimize-omo-config`](../skills/optimize-omo-config/SKILL.md) | 1.2.0 | auto | Checks route ownership against the native resolver before drafting evidence-backed model assignments. | routing |

## Git and pull requests

| Skill | Version | Mode | What it does | Bench |
| --- | --- | --- | --- | --- |
| [`finish-pr`](../skills/finish-pr/SKILL.md) | 0.7.0 | auto | `triage` reviews issue and PR queues without publishing. `full send` takes a change to a merged PR, `full stop` to one you merge; also babysits, modernizes and takes over PRs. Says whether a change is ready for a commit or PR, commits scoped work, opens or updates a labeled PR, and checks it on its exact head commit. Mode `cleanup` removes only the worktrees and branches you approve (formerly `cleanup-worktrees`). | routing |

## Mac, apps and messaging

| Skill | Version | Mode | What it does | Bench |
| --- | --- | --- | --- | --- |
| [`mac-apps`](../skills/mac-apps/SKILL.md) | 1.3.0 | auto | Scripts Notes, Reminders, Calendar, Mail, Finder, Settings, Home, TV, Spotify, calls and iPhone Mirroring; captures window or screen PNGs (formerly `appshot`) and checks Mac health, including real memory use and left-behind processes (formerly `sys-health`). | routing |
| [`moffice`](../skills/moffice/SKILL.md) | 1.2.0 | auto | Reads, edits, creates and exports Word, Excel and PowerPoint files on macOS and Windows. | routing |
| [`messenger`](../skills/messenger/SKILL.md) | 1.0.0 | auto | Reads and replies on Slack, Discord and KakaoTalk; sends only after your approval. | routing |
| [`claude-design`](../skills/claude-design/SKILL.md) | 0.3.0 | explicit | Creates or revises Claude Artifacts (Docs, Slides, Design, Dashboards) through OmO's signed-in browser. | - |

## Knowledge, credentials and explaining

| Skill | Version | Mode | What it does | Bench |
| --- | --- | --- | --- | --- |
| [`notes`](../skills/notes/SKILL.md) | 1.1.0 | auto | Answers from a configured Notion workspace (`notion` mode) or Obsidian vault (`obsidian` mode). Formerly `notion` and `obsidian-vault`. | routing |
| [`vaultwarden`](../skills/vaultwarden/SKILL.md) | 1.2.0 | auto | Unlocks a Vaultwarden or Bitwarden vault with `bw` and signs in with a saved login. | routing |
| [`eli10`](../skills/eli10/SKILL.md) | 1.1.0 | auto | Adapts to the reader, fills missing causal steps, maps concepts or explains how to choose without deciding for the user. | [routing 8/8](../bench/skills/results/eli10-routing.json); no executed bench |

## Origin

All skills were written for agent-mods except the following:

- `eli10` adapts audience guidance from [DreambigOu/ELI5](https://github.com/DreambigOu/ELI5)
  ([MIT](../skills/eli10/LICENSE)) and the approach to understanding gaps from
  [마일드코드](https://www.youtube.com/watch?v=P7RavlVVP60).
- `max-build` master mode ships gabriel's article text unchanged in
  `references/master-prompt-article.md`.
- `max-eval` adapts Anthropic's eval design and hillclimbing workflow
  (source in its `SKILL.md` frontmatter).
- `max-build` ships Q's work prompt unchanged in a fenced block, both in `SKILL.md` and in
  `references/prompt-builder.md`; a test keeps the two byte-identical.

## Gaps

- `claude-design`, `max-eval` and `skill-refresh` are explicit-only and outside the routing bench.
  `claude-design` has no executed bench. `max-eval` has no end-to-end performance comparison.
- `bench/skills/exec/` has units for `max-*`, `init`, `orchestrations`, `swarm` and `herdr` only. The
  other skills have no executed bench, and the `max-build` prompt and master modes have none either.

## Check an installed set

- `/skills` in OmO shows what actually loads. A custom copy can shadow the bundled file.
- `agent-mods skills health` reports shadowed copies and references to skills that are not installed. It changes nothing.
- `/skills groups` shows which groups are on ([skill groups](skills.md#skill-groups)).

Retired and merged skills are listed in [skills.md](skills.md#merged-skills-2026-12-16).
