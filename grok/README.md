# agent-mods for Grok Build

Grok Build uses the `grok` command. From the root of the source checkout,
review `grok/`, then run:

```sh
grok plugin validate ./grok
grok plugin install ./grok
grok plugin details mods
grok inspect --json
```

Check `grok plugin list` first. If `mods` is already present, check its
source before installing another copy. In a noninteractive terminal Grok
refuses installation without confirmation. Only after reviewing the source,
use `grok plugin install ./grok --trust` in that case.
In `inspect`, look for `source.plugin_name` equal to `mods`.

## Use the current model

Run `grok models` to list the models your account can use. Start `grok`
and choose one with `/model` or keep your default. The plugin does not
select a provider, change your model or require a separate installation
per model. Use the `mods:` prefix even if another skill has the same name.

```text
/mods:max-build Add a dry-run option and verify that it writes nothing.
/mods:max-test Design a regression test for a retry after a lost reply. Do not run it.
/mods:max-qa Check the export workflow twice without editing the code.
```

For a design or procedure only, ask for that explicitly. For execution,
the chosen model and session must support the required tools. A proposed
check is not a test result.

For a second review, ask Grok to use the `mods:gate-reviewer` agent with
the original request, diff and test results. Subagents inherit the parent
model unless your Grok configuration overrides it. If delegation is
unavailable, review in the current session instead. The reviewer's read-only
instructions are not a sandbox. Keep Grok's permission checks enabled.
You can also start a dedicated review session from the checkout with
`grok --agent ./grok/agents/gate-reviewer.md`.

This standalone plugin provides these three workflows and one agent.
It does not load Claude hooks, import credentials, transfer sessions or
install the OmO extension. No separate `grok-build` binary is required.

Use `grok plugin disable mods` to pause it, `grok plugin enable mods` to
restore it and `grok plugin uninstall mods` to remove it.

## Verify from the checkout

With Grok and Node.js 24+ on PATH, run `sh grok/test/plugin.sh` for install,
disable, enable and removal. Run `node --test grok/test/models.test.ts` to send test
prompts to a loopback API in a temporary profile. It checks which model
receives each skill or reviewer and its arguments, including a new model
ID outside the known list. It does not measure answer quality.

For a live check, select a model with `/model` and try these separately.
Live sessions use your account quota.

```text
/mods:max-test A retry after a lost reply created two orders. Give only three lines: reproduction, expected stored count, independent control. Do not execute.
/mods:max-qa Export reports success but the file is old. Give only three lines: freshness check, failure, recovery. Do not execute.
```

Check the actual reply, not just a successful exit. Each should deliver
three lines of checks without a preamble or a claim that tests ran.
