# Optional runners: setup and recovery

**No separate worker? Choose local and stop.** You can install either
adapter, use it locally and add a worker later. Proxmox VE is optional.
OmO uses the registered Herdr Core (`hc`) machine, not a separate SSH
connection. Claude Code has its own SSH configuration. [Private sync](sync.md)
is unrelated.

For OmO, match the runner `name` to `hc machine ls`. A direct runner
uses `hc exec --on NAME` for checks and file transfers and `hc run --on NAME`
for terminals, including Doriterm. To reach a worker registered on another
coordinator, set `"hcVia": "gateway"` on that worker in the local runner
file. Verify the route with `hc exec --on gateway -- hc exec --on NAME -- hostname`.
There is no automatic switch to SSH when a machine is missing. `computeVia`
is separate and cannot be used to launch OmO jobs. The default executable
is `~/.local/bin/omo`; set `omo` to override it.

If a connection drops, check the job receipt before retrying. An unreachable
host does not mean the worker failed. A completed job keeps its exit status.
If a fleet refresh finishes after an individual check, the dashboard and
runner panel keep the newest observation for each target. A newer outage
still supersedes a recovery. Changing the target starts a separate history.
File transfers use 4 MiB chunks and verify a checksum before consuming the
data because `hc exec` can truncate large output with a successful exit.

## Choose where work runs

On a [checkout install](../README.md#start-from-a-checkout), pick the
adapter first. A successful first interactive install can then offer
runner setup for each selected adapter. Press Enter to stay local.
An update, a non-terminal install or an existing runner file skips the
automatic prompt. `AGENT_MODS_NONINTERACTIVE=1` suppresses it; pass an
explicit adapter such as `./install.sh omo` to avoid the installer menu too.

| | OmO | Claude Code |
| --- | --- | --- |
| Ask an agent | `$orchestrations setup` | `/mods:orchestrations setup` |
| Terminal wizard | `agent-mods runner setup wizard` | `agent-mods claude runner setup wizard` |
| First worker | `agent-mods runner setup connect ssh ALIAS` | `agent-mods claude runner setup connect ssh ALIAS` |
| Existing PVE guest | `agent-mods runner setup connect pve ALIAS` | Use `connect ssh` with the guest alias. There is no Claude `connect pve` command. |
| Default file | `~/.omo/agent/agent-mods/config-omo-runner.json` | `~/.claude/mods/runners.json` |
| Full path override | `OMO_RUNNER_CONFIG` | `MODS_RUNNER_CONFIG` |

The default OmO path follows the [active agent directory](../src/shared/paths.ts):
`OMO_CODING_AGENT_DIR`, then `SENPI_CODING_AGENT_DIR`, then `agent/` under
`OMO_HOME` or `~/.omo`. Claude uses `CLAUDE_CONFIG_DIR` instead of `~/.claude`
when set. A full path override wins. Never copy one adapter's file over the other.

For an agent-led install, use `AskUserQuestion` (`request_user_input` in
OmO) in the user's language. Ask which adapter to install if unspecified,
then, after an authorized install, ask **separately** where each new adapter
should run jobs. Default to local. Cancellation, no answer or a blank alias
does not authorize a write. For remote work, request only the trusted hc
machine name (SSH alias for Claude). Do not ask for credentials or guess a hostname.
Follow the [OmO](../skills/orchestrations/references/setup.md) or
[Claude](../claude/skills/orchestrations/references/setup.md) setup procedure.

## What counts as success?

1. **Registered:** replace `ALIAS` with the verified worker alias, not
   `localhost`, an IP, `user@host` or SSH flags. `connect` creates a local
   file only if absent. Success does not create a guest, change SSH trust,
   install software, check connectivity or send a job.
2. **Enabled in OmO:** check `/mods modules list`. If `lite` or an explicit
   opt-out excludes `runner`, use `/mods modules on runner` when wanted.
   Run `/mods reload` after inventory changes. `full` does not override
   an empty or unreadable inventory. An environment-level disable still wins.
3. **Reachable:** only after approving network access, run
   `agent-mods runner setup check` or `agent-mods runner status --json`.
   For Claude, follow `/mods:orchestrations` in Claude Code, not the OmO
   commands. Check host identity and job requirements before sending files.
4. **Usable for the job:** a compute-only host is not an AI worker.
   Reachability is not capacity or acceptance. See the
   [OmO dispatch and collection guide](../skills/orchestrations/references/runners.md)
   before sending a repository or relying on a returned result.

## When setup does not proceed

| Observation | Meaning and next step |
| --- | --- |
| OmO `status --json` under `runner` prints `[]` and exits 0; `runner setup check` exits 1 | No configured hosts. This is expected in local mode; there was no SSH failure. |
| OmO lists a default `pve` provider but no hosts | A provider label is not a pool. `agent-mods runner setup show` reads local settings; keep its output private. |
| `connect` reports an existing file (exit 1) | Another process or an earlier install owns it. Inspect the file. For an empty OmO pool, review the proposed `setup provider` and `setup add` commands. Do not reset it to retry. |
| Invalid file | Preserve it. Check the active path and JSON privately. OmO disables the runner, not the console. Claude's wizard will not overwrite the file either. |
| A new-file wizard exits 2 or `connect` rejects an alias | Use an interactive terminal for the wizard, or use the exact noninteractive form above. Verify the alias separately; syntax checks cannot prove where SSH resolves it. |
| OmO status returns a nonempty list and exits 1 | At least one probe failed. Inspect individual results rather than treating every host as down. Do not retry jobs whose start is uncertain. |

## Trace a regression without a server

From the repository root, run the first command for OmO and the second
with Node.js 24+ for Claude. Both use isolated state, not a live PVE host.

```sh
bun test ./test/core-cli.test.ts ./test/runner-onboarding.test.ts
node --test claude/test/runner.test.ts
```

OmO: [`setup.ts`](../src/modules/setup.ts) decides whether to offer setup;
[`onboarding.ts`](../src/modules/runner/onboarding.ts) performs first
registration. [`config.ts`](../src/modules/runner/config.ts) and
[`registry.ts`](../src/modules/registry.ts) decide whether the module can
load. The [CLI](../src/modules/runner/cli.ts) remains the recovery path.
Claude: start with its [installer](../claude/install.sh),
[wizard](../claude/src/runner.ts) and
[config resolver](../claude/skills/orchestrations/scripts/config.mjs).
