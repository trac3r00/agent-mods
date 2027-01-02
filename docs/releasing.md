# Releasing agent-mods

A release is a version commit and a `vX.Y.Z` tag on GitHub. Users install and update from the git
checkout with `install.sh`, or on Windows from GitHub's zip with `install.ps1` (or `/mods update`); nothing is published to npm. The runtime-repair recipes
embed short excerpts of `omo-ai` and Senpi code (see `src/modules/repair/recipes/PROVENANCE.md`). Their terms are in
[THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md), which ships with every copy; agent-mods stays free of charge because of them.

## Build a local release tree

This produces the shared `agent-mods` launcher and both adapters.
`scripts/release-tree.mjs` defines the runtime file list. A fresh
`./agent-mods status` describes host registrations, not package contents.

After [developer setup](../CONTRIBUTING.md#set-up), commit the source you want to test. From that
checkout, with Git and `tar` on PATH, choose a **new** directory under an existing parent:

```sh
npm run release:tree -- ../agent-mods-runtime
node ../agent-mods-runtime/agent-mods.mjs --version
```

The command prints the source commit and output path. It builds **HEAD**, not the index or working
files: staged edits, local assets and even a committed `dist/` are not inputs. A temporary source
tree runs `npm run build` using the checkout's existing `node_modules` and `.host` links. The builder
checks the extension paths and runs the generated CLI against the package version before moving the
result into place. It refuses existing destinations. Keep output outside the checkout or under an
existing `.qa/` directory.

The result includes `dist/`, the TypeScript `src/` and `bin/` used by OmO and its panes, bundled
skills, Herdr files, both installers, package metadata, lockfile, licenses, README and changelog. It is
a private runtime tree, not a development checkout: no Git history, build tooling, host links or
installed dependencies. Open the README's `docs/` links in the
source checkout at the recorded commit, not in this runtime tree.
When product contracts are present, the builder also
copies their selected contract, probe and supporting inputs via `productRuntime`;
this is not the entire development test tree. The CLI version check needs only Node; full use still needs OmO and the
production dependencies. Running the builder does not install, register, tag or publish anything.

**Migration boundary:** a source-only commit can build this tree, but is **not** yet a valid
`install.sh --ref` target. Keep rebuilding and committing `dist/` on installable branches and tags.
The installer expects the CLI before it installs production dependencies; it does not compile
TypeScript. `agent-mods update` and `/mods update` still update Git checkouts, not an extracted
directory. Do not point them at this output. Retiring tracked `dist/` requires an installable
generated Git ref or a coordinated installer and updater change, plus a change to the local
`dist/` parity gate and release cut. This command changes none of those paths.

## Versioning

Releases are batched. A new OmO version triggers a conformance check, not automatically an
agent-mods version bump; cut a release only when extension code or a reviewed repair recipe changes.

| Change since the last tag | Version | When |
| --- | --- | --- |
| A reviewed repair recipe needed for a new OmO (`src/modules/repair/recipes/`, `catalog.ts`) | patch | at once when the extension needs a compatibility fix |
| Fixes (`fix`, `perf`, `revert`) | patch | with the next batch, or at once with `--urgent` for a breakage, security or daily-use fix |
| Features (`feat`, breaking changes before 1.0) | minor | once the batch window (7 days since the last release) has passed |
| Docs, tests, CI, tooling, refreshed compat reports | none | ride along with the next release |

`node scripts/release.mjs plan` reads the commits since the last `vX.Y.Z` tag, classifies them by the
files they ship, and prints the decision, the next version and the lane. `cut` carries it out:

- **main lane**: no unreleased features are waiting (or the batch window has passed). The
  `Unreleased` changelog notes become `## [x.y.z]`, `package.json` is bumped, `npm run check` runs,
  and the release commit is tagged on `main`.
- **maintenance lane**: a compat release while `main` carries unreleased features. The compat commits
  alone are cherry-picked (`-x`) onto `release/<major>.<minor>`, branched at the last tag, in a temporary
  worktree; the release notes are the changelog lines those commits wrote. After the gate passes the
  branch is tagged and merged back into `main` with `-s ours`, so `main` keeps its tree, takes the new
  version and changelog section, and the shipped lines leave its `Unreleased` section. A compat commit
  that cannot be picked alone (it depends on unreleased work) stops the cut and keeps the worktree.
  Commits that mix compat files with other changes are listed and left out; split them.

`cut --dry-run` prints every command without changing anything. Pushing (`--push`: `main`, the
maintenance branch and the tag) is a separate opt-in. The `Upstream OmO` workflow (`.github/workflows/upstream.yml`) checks
omo-ai every six hours and creates or updates one rolling `Upstream OmO conformance` issue with
the newest OmO, newest reviewed release, all unreviewed versions, and the latest mechanical port
result. It closes the issue when the newest version is reviewed. Run
`node scripts/upstream-check.mjs` for the same version inventory, `bun scripts/port-check.ts latest`
for an isolated, non-writing port trial, and `bun scripts/compat.ts latest` for the conformance
gate. A clean port is not a review. `node scripts/upstream-check.mjs --newest-reviewed` prints the newest
local version with a reviewed recipe or a passing report for a tested engine, without contacting npm.
`--json` and `--check` compare against the highest published dist-tag. `--check` exits 3 when that build
still needs review. A tested native build need not have a repair recipe.

## Candidate-specific preflight

`npm run preflight -- installed` audits an engine. In contrast, the
`--candidate <directory> --base <40-character SHA>` mode of
[`scripts/preflight.ts`](../scripts/preflight.ts) compares a *specific*
proposed change with `CANDIDATE_MAP`. It is not a generic check for every
future release. Use `--plan` to inspect the candidate checks before running
them. A plan is not a passing test.

`MAP.SOURCES` checks file fingerprints, including prose. `MAP.SCOPE`
also checks the base commit, inventory and implementation inputs. If either
is blocked, compare the requested change, files, tests and engine against
the reviewed candidate. Do not refresh hashes just to obtain a pass.
For example, the [native provider removal plan](anthropic-native-provider-plan.md)
describes an older target, not the [current billing behavior](anthropic-api-native.md#billing-and-automatic-switching).

## What guards a release

`cut` runs `npm run check` (typecheck, build `dist/`, Bun tests, the bundled skills' Node tests) before it
commits. The check prepares a temporary, repaired copy of the newest reviewed OmO instead of relying
on the installed engine having been repaired. The local CI (`npm run ci`) also fails when the committed `dist/` differs from a fresh build. Before cutting, run
`bun scripts/compat.ts latest`: it prepares the candidate in a throwaway folder
and applies a reviewed repair when one matches. Inspect each check, not only
the exit code. `scripts/compat.ts` marks the recipe check **advisory**:
`!` can coexist with a compatibility pass. Do not claim repaired behavior
for that build. A failed non-advisory check blocks the pass.

The normal compatibility run writes `compat/reports/<omo version>.json`
even on a failed check. Only a pass records `agentMods.testedWith` and
refreshes the generated catalog. `npm run check` selects `--check` instead:
it runs the linked checks without recording a new compatibility result.
Review the report, [catalog](compatibility.md) and README badge together.
`bun scripts/version-catalog.ts --check` diagnoses stale output without writing.

## Cutting a release

`node scripts/release.mjs cut --push` does steps 2-6 below (see Versioning). By hand:

1. Start from a clean `main` with every change committed.
2. Move the `Unreleased` entries in `CHANGELOG.md` under `## [x.y.z] - YYYY-MM-DD` and update the
   compare links at the bottom.
3. Bump `version` in `package.json`, then run `npm run check` (this rebuilds `dist/`, which is
   committed so the installed CLI runs on plain Node).
4. Commit: `chore(release): x.y.z`.
5. Tag the release commit: `git tag -a vx.y.z -m "agent-mods x.y.z"`.
6. Push `main` and the tag: `git push origin main vx.y.z`. The tag push runs
   `.github/workflows/release.yml`, which publishes the GitHub Release with the version's
   `CHANGELOG.md` section as its notes.
7. Inspect the published release and its tag. On a disposable machine approved
   for installation, replace `vx.y.z` with that tag and run
   `sh ./install.sh --ref vx.y.z`, then `agent-mods --version` and
   `agent-mods status --offline`. Confirm the version and registered path.
   A bare `sh install.sh` in the combined checkout opens the adapter menu
   instead of exercising the tagged standalone install.
   To publish or refresh a release by hand (for example after fixing its notes), run
   `node scripts/release-notes.mjs x.y.z --publish`; without `--publish` the script only prints the notes.

## Supporting a new OmO release

Before a release that claims a new OmO version:

- Run `bun scripts/port-check.ts <omo version>` to try the newest reviewed recipe in an isolated
  sandbox. Inspect the clean port or the reported edits requiring a manual rebase.
- Port the runtime-repair recipe with `node scripts/recipe-amend.ts <engine version> <pristine engine> --new --from-recipe <previous>`
  and qualify it as `test/repair-recipes/REPORT.md` describes (fresh apply, revert, native harness).
- Run `npm run compat -- <omo version>` so `testedWith` and `compat/reports/` record it.
- Regenerate the badge and `docs/compatibility.md` from the recorded inputs with
  `bun scripts/version-catalog.ts`. Review the scope described in
  [runtime repairs](runtime-repairs.md) against the [recipe provenance](../src/modules/repair/recipes/PROVENANCE.md).

## Tags

Tags are listed by `git tag` and on the GitHub Releases page.
