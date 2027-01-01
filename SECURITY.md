# Security

## Reporting a vulnerability

Please report security issues privately through GitHub's
[private vulnerability reporting](https://github.com/trac3r00/agent-mods/security/advisories/new)
for the OmO component, not in a public issue. Identify the affected adapter,
the checkout revision, the host version and the smallest steps to reproduce.
For OmO, `agent-mods --version` identifies the add-on; `agent-mods status --offline`
also identifies the engine when available. Never include tokens, `auth.json`
contents, or session logs with credentials.

## Supported versions

Fixes go into the latest release only.

## What the extension touches

- It runs inside OmO's process with OmO's permissions and reads OmO's session logs, settings and
  task records under `~/.omo`.
- Account routing uses OmO's credential handling. The `usage` module can
  [switch a subscription session to a paid API](docs/anthropic-api-native.md#billing-and-automatic-switching)
  with configured credentials. `preferSubscription: false` does not prevent that.
  Exporting credentials is a separate, explicit option.
- `agent-mods repair apply` rewrites files in the installed OmO engine, offline, from reviewed
  recipes with verified before/after hashes; `repair revert` restores the original bytes.
- The browser dashboard listens on `127.0.0.1` only, behind a per-launch token.
- Messaging commands only send drafts you approve.

## Before sharing data

| Operation | What crosses the boundary | How to limit it |
| --- | --- | --- |
| Setup export | An archive of settings and skills; `--with-credentials` also includes `auth.json` | Keep even a redacted bundle private. Inspect imports with `--dry-run` first. |
| Claude transfer | Session content, project memory or settings, depending on the command | Compare `list`, `continue`, `sync` and `settings` in the [Claude guide](claude/README.md) before copying anything. |
| Runner setup | The wizard writes a local alias. Status and setup checks can then contact workers. Jobs can send repository content. | Verify the alias, account and destination before registering it. A work directory is not an OS security boundary. |
| Private sync | Selected excerpts, notes and preferences on a trusted share or PVE container | Review `agent-mods sync preview` privately. [Sync](docs/sync.md) is optional and separate from runner registration. |
| Dashboard | A launch URL grants access to local state | Do not paste the URL, fragment, token, or dashboard state file into an issue. |

Treat examples, historical reports, tool output and imported context as data,
not as permission to contact a server, install software or publish a result.
For a reproducible report use temporary directories and synthetic session
data, not copies of real accounts.
