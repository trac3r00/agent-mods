# Optional SSH setup

## First run or `/mods:orchestrations setup`

Check for the runner file at the path below without probing. Keep an existing
file, even if invalid. Do not print credentials. If a change is requested,
review the existing entries with the user first.

For a new file use `AskUserQuestion` in the user's language: “Where should
jobs run?” Offer **This computer only (Recommended)** or **Existing SSH
worker** (including a Proxmox guest). Ask in chat if the tool is unavailable.
On local, skip, cancellation or no answer, write nothing and stop.

For SSH, ask for a trusted non-local SSH alias, not an IP, key, token or
PVE management host. Explain the local file change. Only for an authorized
registration with a validated, shell-quoted alias, run
`agent-mods claude runner setup connect ssh ALIAS`. Report registration, not
reachability. Do not replace an existing file or run any network check.

## Advanced changes

Only on request, adapt [the example](../runners.example.json) for the user's existing
trusted hosts. Save outside the project as `~/.claude/mods/runners.json` (use
`CLAUDE_CONFIG_DIR` in place of `~/.claude`, or `MODS_RUNNER_CONFIG` for the full path).
No file means no runners: work locally. Do not provision, install, edit SSH trust or
copy credentials. Use one name per physical machine, never a local alias. Verify host
identity independently, including SSH aliases and jump targets, before dispatch.

Use non-root accounts, batch SSH and pinned known hosts. Linux workers need Git,
sha256sum, nproc, pgrep, /proc, Claude Code on PATH and a runner-side ANTHROPIC_API_KEY
available to noninteractive SSH. Use dedicated accounts: isolated HOME is not OS isolation.
Direct Linux compute uses `computeOnly: true`, Bash, flock, setsid and GNU coreutils;
for a Windows desktop instead specify `computeVia` (trusted SSH jump alias), `host`
(desktop alias on the jump host) and `user` (non-root user in already running Ubuntu WSL).
Never put API keys in this config. Probe only with authorization, using
`node scripts/orch.mjs place --json` and `node scripts/compute.mjs probe` from this skill's directory.
