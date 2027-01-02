# Contributing to agent-mods

Use the [documentation map](docs/README.md) to find a feature's owner and
an observable check. `agent-mods` selects adapters. The root `package.json`
builds **OmO**; it does not build the [Claude adapter](claude/README.md#work-on-it).
Check each adapter affected by a change to the combined installer.

## Set up

Requirements: [Bun](https://bun.sh) 1.5+, Node.js 24+ and an OmO installation (its engine provides the
extension's types). Full local CI also needs the [TLA-ts checker](docs/intelligence.md#unified-tla-bounded-verification).
With `tla@0.0.24` installed separately, set `OMO_TLA_BIN` to its absolute executable path.
Use real Node, not a Bun `node` shim.

On a new development checkout, `bun install` prepares dependencies and
`npm run link-host` populates `.host/` from the selected engine. The latter
can download a matching engine for a standalone install. Neither step is
a read-only diagnostic. Do not relink `.host/` during another build.

## Choose the narrowest check first

| Change | Local check from the repository root | What to inspect |
| --- | --- | --- |
| Documentation and version table | `bun scripts/version-catalog.ts --check` | Checks the OmO badge and generated page without writing. It does not validate other prose. |
| OmO installation and workers | `bun test ./test/core-cli.test.ts ./test/runner-onboarding.test.ts` | First registration, installer failure, empty pools and existing configs |
| Claude installation and workers | `node --test claude/test/runner.test.ts` | Standalone config resolution, concurrent registration and noninteractive install |
| Skill discovery | `bun test ./test/core-skills.test.ts` | Catalog, descriptions, mode directories and bundled links |
| Runtime types and source | `npm run typecheck` and `bun lint --no-script` | Resolve missing host links before treating type errors as product failures |
| Shipped CLI | `npm run build` then `node dist/bin/agent-mods.js --version` | Rebuilds `dist/`; review generated changes separately from the source edit |

Use Node.js 24+ for `node --test` rather than a Bun alias. Confirm with
`node -p "process.execPath"` if the same test behaves differently between
shells. For a failed automatic check, distinguish `failed` from `unfinished`.
`skills/max-build/scripts/harness-tests.mjs` runs each Bun file separately.
Its `--timeout` covers the **whole queue**, not Bun's per-test limit.
Reproduce with `bun test ./test/runner-jobs.test.ts`, for example, before
comparing with the suite invoked by `scripts/suites.ts`. Record exit code,
runtime, file and failing assertion. A rerun that passed only in isolation
does not establish why the concurrent run failed.

On Windows run these in Git Bash; the engine is linked with directory junctions, so Developer Mode is not needed. Tests whose
stand-in programs are shell scripts, and tests of code that only runs on a POSIX host, are marked `posixTest`
(`test/platform.ts`) and skipped there. `npm run compat`, `preflight` and the release scripts need macOS or Linux.
Check in files with LF endings: `.gitattributes` keeps them that way whatever `core.autocrlf` says.

## Every change works on macOS, Windows and Linux

`npm run ci` is the full OmO gate, not the default command for a local-only
checkout. It runs both test suites on all three systems: here, and on the other two over SSH with the exact files in your
checkout, committed or not. It fails when a system fails and also when it could not be checked. Name the machines once per clone:

```sh
git config agent-mods.windows <ssh destination>
git config agent-mods.linux <ssh destination>    # may use a configured compute runner instead
git config agent-mods.macos <ssh destination>    # when you work on Windows or Linux
```

The local platform needs no SSH destination. A missing remote Windows or
macOS destination fails the gate. For Linux without a destination the script
tries compute; no eligible compute host is **not** a passing check.
Each machine needs Bun 1.4+, Node.js 24+ and Git, and SSH that signs in without a prompt. Nothing is installed there and
the folder is deleted afterwards. A pass is reused until a file other than Markdown or `docs/` changes.
`bun scripts/platforms.ts` runs only this part; `--force` repeats a pass and a name such as `windows` limits it to one system.
The full output of a failed run is in `.git/agent-mods-platforms/`. Nothing is sent while a new file looks like a credential.

The pre-push hook (`npm run ci:hook`) checks the commits you push, not what your folder happens to hold: when the two differ
it checks the commit in a temporary worktree.

- A feature that starts a macOS program needs its Windows and Linux counterpart in the same change.
  `test/platform-owners.test.ts` fails without them; an exception needs an external reason in its list.
- The `one-platform` rule in `.slop.json` refuses `if (platform !== "darwin") return` while you edit.
- Use the shared owners before writing a new branch: `src/shared/open.ts` (browser), `desktop-notify.ts`, `shell.ts` (quoting,
  Git Bash, npm), `process-table.ts`, `paths.ts`, and `skills/vaultwarden/scripts/secret-store.mjs` (tokens and passwords).

The merge gate runs outside hosted CI. `npm run ci:hook` sets Git's hooks
path to `.githooks`; inspect existing hooks before enabling it. The
[release and upstream workflows](docs/releasing.md) serve different purposes.
Run `bun scripts/formal.ts` for all models or
`bun scripts/formal.ts --changed src/modules/usage/subscription-fallback.ts` for a specific change.

To try your checkout inside OmO: `omo install ./` from the repository (and `npm link` for the
`agent-mods` command). Do not also keep a global install registered; `agent-mods status`
reports a second registered copy.

## Reporting an issue

Search for duplicates first. For a [bug](.github/ISSUE_TEMPLATE/bug_report.yml),
give the smallest reproduction and distinguish expected from actual behavior.
For a [feature](.github/ISSUE_TEMPLATE/feature_request.yml), describe the blocked
task and an observable result. Redact secrets, account details, private paths
and session content from all examples, logs and screenshots.

## Making a change

- Keep changes focused; one behaviour per commit.
- Commit subjects read `type(scope): summary`; `npm run ci` checks them.
- Add or update tests with behaviour changes.
- Add a line to the `Unreleased` section of `CHANGELOG.md` for anything a user would notice.

Use one draft PR per goal and update it as you work. Fill in the
[PR template](.github/PULL_REQUEST_TEMPLATE.md) even when using a CLI.
Report local results and gaps rather than inferring success from an empty
checks tab. Mark ready after local checks pass. Omit automatic model or tool
signatures; keep contributor credit and relevant disclosures.

The templates adapt [GitHub Docs’ rationale and change prompts](https://github.com/github/docs/blob/main/.github/PULL_REQUEST_TEMPLATE.md),
[Vite’s review guidance](https://github.com/vitejs/vite/blob/main/.github/PULL_REQUEST_TEMPLATE.md)
and its [bug](https://github.com/vitejs/vite/blob/main/.github/ISSUE_TEMPLATE/bug_report.yml)
and [feature](https://github.com/vitejs/vite/blob/main/.github/ISSUE_TEMPLATE/feature_request.yml) forms.

## Conventions

- `bun lint` must report nothing; `npm run ci` runs it. The rules are in `bunfig.toml`. Fix the cause instead of disabling a rule on a line.
- Docstrings explain a non-obvious contract, policy or failure mode; they do not restate a name.
- Background `setTimeout` callbacks go through `safeTimeout` or `guarded` in `src/shared/timers.ts`.
- Bundled skills: [docs/skills.md](docs/skills.md) holds the routing rules and catalog;
  `bun test test/core-skills.test.ts` names the fix for anything a new or changed skill misses.
- `test/agent-text.test.ts` checks the remaining code conventions and names each fix.

## Runtime repair recipes

Recipes in `src/modules/repair/recipes/` are generated, never hand-edited: use
`scripts/recipe-amend.ts` and qualify the result as `test/repair-recipes/REPORT.md` describes.
Hand-edited hashes break in-place upgrades for installations repaired by an earlier recipe.
Register a recipe in both `src/modules/repair/catalog.ts` (the full catalog for tooling, status and upgrade) and the
`RECIPE_LOADERS` map in `src/modules/repair/index.ts` (startup and `agent-mods repair` load one build at a time);
`test/core-repair.test.ts` fails when the two disagree.

## Releases

See [docs/releasing.md](docs/releasing.md). A release is a tagged commit on GitHub.
