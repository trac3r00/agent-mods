# unified-TLA: limits, replay and contracts

How bounded checks share this computer, how a counterexample reaches a real
test, and which contracts can be reused. For writing models, installing engines
and reading verdicts see [intelligence.md](intelligence.md#unified-tla-bounded-verification).

```sh
bun run unified-TLA --explain --changed src/modules/runner/identity.ts  # read-only impact and coverage
bun run unified-TLA --changed src/modules/runner/onboarding.ts          # affected models
bun run unified-TLA --replay --changed src/modules/runner/onboarding.ts # also replay tests
bun run unified-TLA --fresh                                            # all models, no cache
```

The two onboarding commands select [the first-registration model](../formal/runner-onboarding.tla.ts).
`--replay` also runs [the onboarding suite](../test/runner-onboarding.test.ts).
Look for both the model verdict and the replay exit code; a cached bounded
result on its own says nothing about the current CLI. The entry is
[scripts/formal.ts](../scripts/formal.ts):

```text
bun run unified-TLA [--fresh] [--replay] [--changed path ...]
bun run unified-TLA --explain [--json] [--changed path ...]
bun run unified-TLA --product id [--root PATH | --isolate] [--fresh]
bun run unified-TLA --check-updates [engine] | --update engine [x.y.z]
```

- `--fresh` and `--replay` can be combined. Without `--changed`, `--replay` runs all mapped replays. Put both flags before `--changed`, which needs at least one path and treats every following argument as a path.
- An exact match on a model, source, companion (such as `Gate.cfg` for `Gate.tla`), replay input or input inherited via `combines` selects the corresponding model. `formal/models.json` and checker sources select all. For checker edits the CLI and changed-path CI bypass cached results.
- [Product checks](#products) target another local project by ID. `--isolate` checks a disposable copy instead of the live checkout.
- Exit 0: passed, or `[skipped] no mapped changes`. Exit 1: `violation`, `inconclusive`, `deferred` or a replay that did not pass. Exit 2: usage error or an error before a verdict.
- `--update` and `--check-updates` contact the npm registry; `--update` installs.

## Inspect a working tree without running a checker

```sh
agent-mods graph                              # busiest directory boundaries, model inventory
agent-mods graph src/modules/runner/identity.ts
agent-mods graph --json                       # full source graph and contract inputs
bun run unified-TLA --explain --json --changed src/modules/tx/flow.ts README.md
```

In a trusted OmO session, `/harness graph` shows the overview and
`/harness graph path/to/file.ts` inspects one file. The CLI accepts several
paths. `agent-mods graph` also works without a formal manifest. `--explain`
requires the manifest and runs at the Git root. Neither starts a checker,
reserves a slot, runs a test, installs a graph service or executes project code.

For `identity.ts`, `selected` includes `formal/delivery.tla.ts`. A second
model reachable through `jobs.ts` is a **candidate**, not a selection.
Inspect the indicated chain before adding a source to `formal/models.json`.
`--changed` never runs a model solely because of a static reference.
`tests` shows one shortest path per reachable test, starting at the test.
An unindexed path can still select models, for example `formal/replays.json`.

The graph is built on demand from Git's tracked and nonignored untracked
working files. It rechecks file identity, size and timestamps before returning.
If they changed during indexing, rerun. The fingerprint covers indexed source
contents and the expanded contract inventory, not the entire checkout. There is
no background watcher or persistent index; query again after editing.

The harness recognizes relative JS/TS references, including type imports,
literal dynamic imports and file names in tests. These are static hints, not
runtime call edges. Computed paths, aliases, external packages and calls across
other languages may be missing. Binary files, symlinks, files over 1 MB and
excluded paths such as `dist` and `node_modules` are omitted. `--json` with
no paths returns `nodes` with `uses` edges, `boundaries` grouped by directory
and `models`; file queries return `queries` and selected contract details.

### This repository's manifest, 2026-12-31

[formal/models.json](../formal/models.json) lists 21 models, 14 with a `replay`.
`apple`, `sidebar-git`, `premise`, `tx-flow`, `swarm-routing`, `sync` and
`runner` have none; `--replay` reports them as `[unmapped]`, and fails if no
selected model has one. Replay test paths also select their models, even if
the test is not repeated under `sources`. Editing `test/formal-wave1.test.ts`
selects the three wave 1 models. The shared `test/formal-native.ts` replay
driver selects the four native models listed in `formal/replays.json`.
More detail: [wave 2](unified-tla-wave2.md), [wave 3](unified-tla-wave3.md),
product checks [wave 2](unified-tla-products-wave2.md) and
[wave 3](unified-tla-products-wave3.md).

Checked on the uncommitted tree based on `6256e20` with `bun --no-install scripts/formal.ts`:

| Arguments | Output | Exit |
|---|---|---|
| `--changed README.md` | `unified-TLA [skipped] no mapped changes` | 0 |
| `--changed` | `[inconclusive]` and the usage line | 2 |
| `--product nope` | `[inconclusive]`, `Unknown product: nope` | 2 |

These examples show argument handling and selection only. The limits below come from the source
(`formal-hook.ts`, `unified-tla.ts`, `formal-product.ts` in
`src/modules/intelligence/`), not from a timing run.

## Cost

| Situation | What happens |
|---|---|
| No manifest, untrusted project or unrelated edit | No checker, lock or cache is loaded |
| Nothing relevant changed since a completed search | The remembered verdict is shown as `(cached)` |
| A relevant input changed | Affected models run one at a time at reduced priority |
| Another check is running on this host | The CLI waits up to 60 s. The session hook defers at once |
| Load per core above 2 (hook only) | Deferred |
| Time budget used up (10 s hook, 120 s CLI, 30 s per model) | The rest is deferred; a model stopped midway is inconclusive |

`deferred` means **not checked**. It is never reported as a pass and the CLI
exits 1. After a deferral the hook keeps the earlier baseline, so the same edit
is selected again at the end of the next turn. There is no timer, polling or
background process. A closed session loses that reminder; run the CLI.

**One check per host.** The lock is an open SQLite transaction in
`~/.omo/tools/unified-tla/state/`. The system releases it when its holder
exits or is killed. A waiter is woken by a file event on a normal release;
after a crash it retries at its 60 s limit. Replays hold the same lock.
A replayed test that starts this CLI itself waits and is then deferred.
Tests that call the checker directly are not covered by the lock.

**Cancellation.** Ctrl-C, SIGTERM and SIGHUP stop the checker or test tool with
all its children, then release the lock. If the CLI itself is killed with
SIGKILL, the lock is released but a running checker can outlive it.

**Remembered verdicts.** Only completed `bounded` searches of self-contained
TLA-ts models on the managed checker are kept. The key covers the model, every
mapped input, the contract, the nearest and parent `tsconfig.json` and
`package.json` files, the platform and the installed engine and Node files.
Violations, incomplete checks, models that import anything, other engines,
`OMO_TLA_BIN` and a `tsconfig.json` with `extends` always run again. Inputs that
change during a check make it inconclusive. This includes `--fresh` runs and
uncached agent traces: the CLI tracks the selected files and both manifest
paths independently of the verdict cache. `OMO_TLA_STATE_DIR` (absolute) moves
the lock and verdicts; processes with different values do not share the limit.

## Replay a counterexample

`replay` in `formal/models.json` is a Bun test path. A native replay is one typed
object, in `formal/replays.json` under the same model. It names a test. It cannot
carry a command, option or environment variable.

| `runner` | Fields | Notes |
|---|---|---|
| (string) | `"test/x.test.ts"` | Bun |
| `cargo` | `manifest`, `target`, `test` | One integration test, `--locked --offline` |
| `swift` | `package`, `test` | `Target.Suite/test`, XCTest or Swift Testing |
| `apple` | `scheme`, optional `project` or `workspace`, `targets` | The [Apple matrix](../skills/max-test/apple.md), macOS only |
| `pytest` | `file`, `test` | `python3` on PATH |
| `go` | `module`, `package`, `test` | No downloads, no cached result |
| `ctest` | `build`, `test` | Builds the configured directory first |
| `playwright` | `file`, `test` | Installed in the project; one worker, no retries |

`formal/models.json`:

```json
{
  "formal/stream.tla.ts": {
    "property": "LatestStream",
    "sources": ["crates/stream/src/lib.rs", "crates/stream/tests/order.rs", "formal/replays.json"],
    "replay": "test/formal-native-stream.test.ts"
  }
}
```

`formal/replays.json`:

```json
{
  "formal/stream.tla.ts": { "runner": "cargo", "manifest": "crates/stream/Cargo.toml", "target": "order", "test": "replays_trace" }
}
```

Loaders released before typed replays reject anything but a Bun test path, and a
running session keeps the loader it started with. The Bun test is a real entry
for them: `nativeReplayTest(model)` from `test/formal-native.ts` runs the same
native replay. The current CLI starts the native tool directly. In an ordinary
`bun test` the entry checks the mapping and what the tool would receive, without
a build. A project that needs no older loader may put the typed object in
`formal/models.json` itself.

List native sources and tests under `sources`: directories are not watched.

Each model has one `replay`. When two languages share a model, only the mapped one
receives checker counterexamples. `formal/wave2/request.tla.ts` replays in Cargo;
its Swift implementation is checked separately by `test/formal-wave2-native.test.ts`
with `WAVE2_NATIVE=1`.

The test receives this run's violations, or nothing on a clean run:

* `UNIFIED_TLA_TRACES`: JSON array of `{ model, detail, steps }`. `detail` is cut at
  4000 characters, `steps` is complete.
* `UNIFIED_TLA_STEPS`: one `model<TAB>step` line per step, for tests without a JSON parser.

Fail on an unknown step, and run a fixed schedule when there are no steps.

A replay passes only when the tool reports that the named test ran and passed,
with none skipped. Otherwise it is `failed`, `timeout`, `cancelled`,
`unsupported` (missing tool or platform) or `inconclusive` (exit 0 without that
proof). All of these exit nonzero. A passing replay does not erase a violation.
The runner cannot tell whether a test used the steps it received.

Replays execute project code. Use them only in trusted checkouts; the session
hook never runs them.

## Products

Twelve products are checked from this repository without a manifest of their own.
The list and the one path of each are fixed in
`src/modules/intelligence/formal-product-list.ts`: `~/Developer/<id>` for
church-transcribe, opencua-browser, openusage, open-wispr, OpenX32, OpenPresenter,
praise-rm, Chodae-Control and bop, `~/src/<id>` for bop-gadget-sdk,
agent-memory-platform and vw. No other directory is looked at.

`formal/products/<id>/` holds the bounded model, `contract.json` with the mapped
product files, and `probe.ts`, which runs the product's own code. A pass needs
both. A good model never hides a probe that failed, stopped or did not run.
The explicit `--product` command allows a probe 120 s (the hook's limit is below),
exits 0 only on `passed`, and does not accept `--root` with `--isolate`.

```sh
bun run unified-TLA --product OpenX32                    # the real path
bun run unified-TLA --product OpenX32 --root /some/copy  # an explicit copy
bun run unified-TLA --product OpenX32 --isolate          # evidence on a disposable copy
```

**In a session.** The hook acts when the session directory is exactly that path,
the project is trusted, it has no `formal/models.json`, and a mapped file changed
in the turn. The model and the probe get 5 seconds each, only while no other check
runs and the load per core is at most 1.5. A probe that needs longer is stopped,
and the notice is `deferred` and names the command to run. The hook does not start
that probe again for 30 minutes, or until the probe or Bun changes. An edit of the
product alone does not shorten that, so a slow probe never costs 5 seconds on every
turn. A busy host is tried again at the end of the next turn. The same deferral or
contract error is shown once per session; a new one, or the same one after a
recovery, is shown again. An identical result of the last ten minutes is reused, so
two sessions do not repeat one edit. Nothing is reused from a cancelled run or when
a mapped file was touched during the check, even if its text is the same again.
A pass is stored only when all inputs of the probe are known: the mapped files, the
product's folder here, every module its scripts import and the files beside a shared
module that looks in its own folder. A probe script that otherwise names a parent
folder always runs again. Compilers are not part of the identity.
Each probe gets a temporary directory of its own, which is removed when it ends or
is stopped.
A session in another directory, a subdirectory or a worktree is not covered.

**Trust.** The hook asks for the project's trust again before it starts anything.
The probe is reviewed code from this repository, started without a shell, with
package installation off and only `PATH`, `HOME`, `TMPDIR`, `LANG` and the traces
in its environment. It does execute product code with your user's rights. A mapped
file that is missing, listed twice under two names, or linked to a place outside the
product stops the check before any mapped file is read.

**Evidence.** `--isolate` copies only the mapped files, so an unmapped read fails.
On the copy it requires a pass, then drives the hook: an unrelated and an untrusted
edit run nothing, a related edit is checked or deferred with its command, emptied
and deleted files do not pass. It confirms that the product's mapped files did not
change; if they did, the evidence fails even when every step on the copy passed. Emptied files show that the probe depends on them, not that it finds every defect.

**Installed releases.** `npm run release:tree` adds the contract of each listed
product that has one, the modules those contracts import and the command itself,
`bun scripts/formal-products.ts --product <id>`, which is also the one that notices
name. A product without a finished contract is left out, and the hook reports it as
inconclusive there. Tests, reference models and other scripts are not shipped.

## Test engine without a network

```sh
npm run link-host -- --offline
```

This fills `.host/standalone` from tarballs that npm already cached for the
engine `omo` runs. It checks their integrity, name and version, and never
installs, downloads or runs package scripts. The engine family, typebox, chord,
esbuild and the esbuild binary for this platform are required: a missing one is
named and stops the setup. Other third-party SDKs are left out and listed.

A kept engine is checked again on every run. If a required package is absent,
unreadable or another version, only that package is added or replaced, after all
required packages could be prepared from the cache. If anything fails, replaced
packages are put back, and `.host` keeps its links and every engine it already has.
The check reads package names and versions, not every file.

## Contracts

| Model in `formal/wave1/` | Bounds | Replayed against |
|---|---|---|
| `async-generation.tla.ts` | Two requests, cancel at any time | `verify()`, which must not publish a superseded or cancelled run |
| `sqlite-recovery.tla.ts` | One key, two crashes | The sync hub, killed before and after its real commit |
| `ownership.tla.ts` | One job, two workers, one handoff | Event traces judged by the separate `agent-tla` CLI |

`replay.ts` provides `drive(steps, actions, invariants)` for new drivers. The
ownership driver is a small reference lease, not a product scheduler. Its test is
skipped where `agent-tla` is absent.

```sh
bun test test/formal-wave1.test.ts                  # contracts against real code
bun formal/wave1/probe.ts                           # each contract, then each with one guard removed
bun formal/wave1/replay-probe.ts pytest go ctest    # correct and faulty code in real tools
```

These are bounded safety checks. They do not show that work eventually finishes,
and they say nothing about code outside the mapped sources.
