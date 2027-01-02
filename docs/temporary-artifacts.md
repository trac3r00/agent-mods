# Temporary artifacts

The `artifacts` module of the OmO distribution (`src/modules/artifacts/`) loads by default in both the full and
lite module profiles. Before every agent start it adds one system instruction, tagged
`<agent-mods-temporary-artifacts>`, asking the agent to track temporary artifacts, clean up disposable files and
move required deliverables into the project before reporting completion. The block is added once.

The Claude Code plugin in `claude/` has no matching module; do not expect this behavior there.

## What the instruction asks

- Track scratch files and directories wherever they are, not only under `/tmp` or `$TMPDIR`.
- Use a unique task directory, with `finally`, traps or other teardown that also runs on failure or cancellation.
- Write or move deliverables into the project, update references and report the final paths.
- Stop owned processes that use scratch files before removing them. Inputs of active jobs stay until their owner
  has used them and cleans them up.
- Delete only this task's disposable files and directories, never shared or preexisting data.
- Verify the cleanup, and list exact leftovers with the reason for each.

This is an agent instruction, not a filesystem sweeper. It does not inspect or
delete arbitrary existing temporary files, and cannot guarantee cleanup after
a process crash or an agent ignoring instructions. After an interrupted run,
check the reported paths yourself before deleting anything.

## Turn it off or on

Inside OmO:

```text
/mods modules list
/mods modules off artifacts
/mods reload
```

`/mods modules on artifacts` turns it back on. The environment variable `AGENT_MODS_DISABLE` (comma-separated
module ids) also keeps it from loading.
