# Agent Mods for Claude Code

Work skills for Claude Code, and your OMO sessions in it. Stop in OMO, open Claude Code in the same folder, and
continue the same conversation.

It is the Claude Code distribution of agent-mods. Today it is maintained as the `claude/` folder of
[agent-mods](https://github.com/trac3r00/agent-mods), next to the OmO distribution. Everything it uses is in this
folder: skills, hooks, the reviewer agent and the transfer code. It has no runtime dependencies, and it does not
load the OmO copies of the skills.

| Path | What it holds |
| --- | --- |
| `.claude-plugin/plugin.json` | Plugin manifest. The plugin is named `mods`, so skills are `/mods:<name>`. |
| `skills/` | 21 self-contained skills |
| `hooks/hooks.json` | `SessionStart`, `UserPromptSubmit`, `PreToolUse` and `PostToolUse` hooks |
| `agents/gate-reviewer.md` | The `mods:gate-reviewer` agent |
| `bin/adapter`, `src/` | The command, session transfer and hook code |
| `test/` | Command, transfer and end-to-end tests |

## Install

Use the full repository checkout. You need [Claude Code](https://code.claude.com/docs/en/setup) and either Bun or Node.js 22.18+.

```sh
git clone https://github.com/trac3r00/agent-mods.git
cd agent-mods/claude
./install.sh
agent-mods claude status
```

From the repository root, `./install.sh claude` installs the same plugin and adds the `agent-mods` launcher.

This makes two links: `~/.claude/skills/mods` to this folder, so Claude Code runs it from here, and
`~/.local/bin/agent-mods` for the shared command. Edits here apply to the next session.
Add `~/.local/bin` to `PATH` or use `../agent-mods claude status` from this folder.

On the first terminal install, press Enter for local work or enter a trusted
SSH alias for a separate worker (an existing PVE guest works). To set up
later, run `agent-mods claude runner setup wizard` or ask `/mods:orchestrations setup`
in Claude Code. Agent-led installs should use `AGENT_MODS_NONINTERACTIVE=1`
and follow the [setup questions](skills/orchestrations/references/setup.md)
after installation. Registration never connects or replaces an existing file.

```sh
./uninstall.sh            # removes the plugin link; keeps the shared command
./uninstall.sh --purge    # also removes what was copied from OMO
```

`--purge` keeps every session you continued in Claude or have open, every memory note you wrote or edited there, and any
MCP server or rules file you changed since. Everything else it copied is removed.
Neither command touches OMO or this folder.

On Windows, run `..\agent-mods.cmd install claude` from this folder to register the plugin and shared command without OmO.
Use `agent-mods claude uninstall` to remove the plugin. This path has not been tested on Windows.

The runner list is `~/.claude/mods/runners.json`. `CLAUDE_CONFIG_DIR` moves it with the rest of Claude's
configuration, and `MODS_RUNNER_CONFIG` names another file. `agent-mods claude help` lists the commands and options.

## Continue an OMO session

Open `claude` in the project. The five newest OMO sessions of that folder from the last 30 days are already there
(files over 64 MB wait for `agent-mods claude continue` or `sync --all`):

```text
OMO: "Fix the login" (2m ago) is ready here. Type /resume to continue it, or pick one of 4 more.
```

Or go straight in from the shell:

```sh
agent-mods claude continue               # the newest OMO session of this folder
agent-mods claude continue login         # by words in its title or first prompt: this folder first, then all others
agent-mods claude list --all             # sessions of every folder, with ids
agent-mods claude sync --all             # bring over every session of this folder, whatever its age
```

If several sessions match, `continue` lists them with ids instead of guessing.

### What comes over

| From OMO | In Claude Code |
| --- | --- |
| Messages, tool calls and results, images, times | The same, word for word, under the same session id |
| Compaction | The same summary and the same kept messages; earlier messages stay readable above it |
| Claude's signed reasoning | Kept as it is |
| Other models' reasoning | Sent as text, which is what OMO does when you switch models |
| Subagent transcripts OMO still has | Subagent transcripts of the session |
| Open todos and an active goal | Told to Claude when the session opens |
| Project memory | Claude's auto memory for the project, refreshed when a session starts |
| MCP servers and global `AGENTS.md` | Only when you run `agent-mods claude settings --apply` |

Without `--apply`, `agent-mods claude settings` only shows what it would add. Keys written directly in OMO's `mcp.json` are
copied into Claude Code's configuration. Headers that OMO reads from a file or variable stay there: Claude Code asks
`agent-mods` for them when it connects, so those servers need this folder and OMO's `mcp.json` to stay in place.

### What does not

- Running jobs, monitors, subagents and `eval` variables. They belong to the OMO process.
- Branches you had left. The command says how many messages they hold.
- An enforced goal. Claude Code lets only you set one: type `/goal` with its text.
- Tool names. The history keeps OMO's names, and Claude is told which of its own tools do the same work.
- OMO's own features: account routing, runtime repairs, the dashboard and browser chat.

### If both sides moved on

A transcript is only ever added to, never replaced. Once you continued a session in Claude, or have it open there, OMO's
newer turns open as a second session, and the command names both.

### Very long sessions

Up to about 800k tokens of live history stay inline. Beyond that, the oldest large tool outputs move to files Claude can
read. For a model with a smaller window, lower it: `agent-mods claude continue --max-context 150000`. That session keeps the
lower limit afterwards.

## Skills

Type `/mods:<name>`, or just ask; Claude picks most of them by itself.
`claude-design`, `max-eval`, `orchestrations` and `swarm` run only when you type them
(`disable-model-invocation: true`). A mode is the first word after the name, for example `/mods:notes obsidian`
or `/mods:finish-pr cleanup`.

| | |
| --- | --- |
| Build and check | `max-build`, `max-test`, `max-qa`, `max-fast`, `max-eval`, `finish-pr` |
| Many agents | `swarm`, `orchestrations`, `watcher`, `herdr` |
| Model and effort review | `optimize-claude-config` |
| Projects | `session-continuity`, `reorient`, `init`, `notes`, `eli10` |
| Apps | `messenger`, `mac-apps`, `moffice`, `claude-design`, `vaultwarden` |

Use `/mods:eli10` to adapt an explanation to an audience, trace a missing
step or discuss criteria before choosing. There is no default age.
For example: `/mods:eli10 I know what a retry is. How can it duplicate a charge?`

After an edit, Claude is told about skipped tests, empty catch blocks, TODO stubs and narrating comments it just added.
Turn that off in `/config`, under this plugin's "Check edits for leftovers".

With the plugin enabled, `Edit` and `Write` also check `.harness.json` before
writing regular text files up to 1 MB. Block rules reject the edit; warnings
give Claude context. Bash and PowerShell calls that the hook recognizes as
Git pushes or PR creation check the proposed refs. This is not a Git hook:
commands outside Claude, arbitrary scripts and direct API calls are not covered.
Run `/mods:max-build harness` for the full change and its related tests.

Add `TX` to a request for skill selection and verification guidance. It does
not switch your model, change effort or grant permissions. Try `/mods:init verify`
to write a project verification skill, `/mods:max-test bugs` for dependency
reports, or `/mods:max-qa council` for reviews with available providers.

## If something is off

`agent-mods claude status` checks Claude Code, the plugin and the OMO session folder. Uninstalling the plugin leaves the shared launcher in place.

Claude Code's transcript format is internal and can change in any release. `npm run test:claude` installs into an empty
configuration, resumes a session in your installed Claude Code and checks what it sends. It uses a local stand-in for
the API, so it costs nothing. `test/compare-with-omo.ts` compares every OMO session you have with what OMO's own engine
would send.

## Work on it

```sh
npm install      # TypeScript and Node types, for checking only
npm test         # command and transfer tests: test/*.test.ts
npm run test:skills   # each skill's own node:test suites
npm run validate      # claude plugin validate .
npm run check    # Bun 1.5+ lint, types, plugin validation, all tests
```

Run these in this folder. `test:claude` and `check` need an installed Claude Code. The comparison script needs a
folder that holds the `node_modules` of an `omo-ai` install, and only reads:

```sh
bun test/compare-with-omo.ts <folder> [session id prefix]
```

`src/omo.ts` reads OMO, `src/convert.ts` turns a session into Claude Code's format, `src/claude.ts` writes it.
[docs/porting.md](docs/porting.md) has the rules for bringing over another agent-mods skill.

MIT. See [LICENSE](LICENSE).
