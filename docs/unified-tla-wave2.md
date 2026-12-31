# Unified-TLA: Rust, Swift, stream and IPC contracts

This is an [experimental checker report](unified-tla.md#extended-checker-experiments).
For the local model and CLI, use [the checkout example](unified-tla.md#run-in-this-checkout).

Four small models in `formal/wave2/` describe ordering bugs that types do not catch. Reference code in Tokio and
Swift is run through every transition of its model, and through the shortest counterexample of each weakened guard.

| Model | Contract | Native code | States |
|---|---|---|---|
| `request.tla.ts` | Replace, cancel, dispatch and reply on one slot. A caller is resumed once, and "no effect" is only claimed when nothing was sent. | `rust/src/request.rs`, `swift/.../RequestSlot.swift` | 31 |
| `view.tla.ts` | SwiftUI `.task(id:)` loads A, B, A. Only the newest load of a visible view changes it. | `swift/.../LatestLoad.swift` | 37 |
| `stream.tla.ts` | Chunks survive a lost line and an early stop until the host saved and acknowledged them, or a local file has them. | `rust/src/stream.rs` | 544 |
| `ipc.tla.ts` | One mutating request keeps its id over a reconnect. It takes effect once and settles once. | `rust/src/ipc.rs` | 56 |

## Weakened guards

| Model | Guard removed | Property that breaks |
|---|---|---|
| request | `dispatch-after-cancel` | `noEffectClaimIsTrue` |
| request | `reply-without-generation` | `replyBelongsToRequest` |
| request | `cancel-keeps-continuation` | `resumedAtMostOnce` |
| view | `compare-id-only` | `latestLoadWins` |
| view | `disappear-keeps-load` | `hiddenViewIsFrozen` |
| stream | `finish-before-ack` | `finishLosesNothing` |
| stream | `resend-without-dedupe` | `savedExactlyOnceInOrder` |
| stream | `reconnect-without-rewind` | `savedExactlyOnceInOrder` |
| ipc | `retry-without-dedupe` | `effectAtMostOnce` |
| ipc | `duplicate-reply-settles` | `settledAtMostOnce` |
| ipc | `cancel-claims-no-effect` | `resultIsHonest` |

`explore.ts` holds these edits. Each must match its model text exactly once, so a model change that moves a guard
fails the test instead of silently testing nothing. The native `Fault` values exist only for these replays: leave
them out when you copy a contract into a product.

## Run

```sh
bun test ./test/formal-wave2.test.ts                        # models and weakened guards, well under a second
WAVE2_NATIVE=1 bun test ./test/formal-wave2-native.test.ts  # adds TLC, Cargo and SwiftPM, about 40 s cold
```

Without `WAVE2_NATIVE` the native tests report as skipped. They need tla-ts, Cargo with the locked crates in its
offline cache, and Xcode on macOS 15 or later. Builds use one job and run one after the other.
A skip is not a native pass; the Swift test also skips outside macOS.

## Through the unified-TLA command

[formal/models.json](../formal/models.json) maps each model to its native sources and one Bun entry
(`test/formal-native-<model>.test.ts`); [formal/replays.json](https://github.com/trac3r00/agent-mods/blob/25aa468c9c2952fdc6c9ab4c06a85184739e2b80/formal/replays.json) names the native test.

| Model | Native replay | What that replay does not run |
|---|---|---|
| `request` | Cargo, `request` / `replays_trace` | Swift `RequestSlot`: use the `WAVE2_NATIVE=1` command |
| `view` | Swift, `ContractTests.ViewTests/testReplaysTrace` | |
| `stream` | Cargo, `stream` / `replays_trace` | |
| `ipc` | Cargo, `ipc` / `replays_trace` | |

```sh
bun run unified-TLA --replay --changed formal/wave2/rust/src/stream.rs
```

Replays build and execute project code. The flags, exit codes and replay verdicts are in
[unified-tla.md](unified-tla.md). Timings, state counts and the 5,746 transitions on this page are recorded
figures; the 2026-12-31 source check of this page ran no model, test or build.

After a model change, write the fixed schedules again:

```sh
bun -e 'import { counterexamples, rows } from "./formal/wave2/explore.ts"; await Bun.write("formal/wave2/counterexamples.tsv", rows(counterexamples()))'
```

## Schedules

* `counterexamples.tsv` has one case per line: model, weakened guard or `-`, actions, expected state, separated by tabs.
* `WAVE2_CASES` points the native tests at another file of that form. The Bun test passes all 5,746 transitions.
* `UNIFIED_TLA_STEPS` from the unified-TLA runner replaces the fixed schedule of `replays_trace` and
  `testReplaysTrace`. An unknown step fails.

## Bounds

* Two requests; three loads and one disappearance; two chunks and two lines; one IPC request, one disconnect and two
  replies in flight. Nothing is proved beyond these, about timing, or about fairness.
* The models say what may happen, not that progress happens. Buffers and back-pressure are not modelled: the
  free-running stream test found a deadlock in an early `deliver` that every transition replay had passed. Its fix is
  `WINDOW`, which keeps all outstanding acknowledgements within the channel that receives them.
* "Saved" means written to a file that is read back. There is no `fsync`, so power loss is not covered.
* `Server` keeps receipts in memory. A peer that restarts needs durable receipts; see `sqlite-recovery.tla.ts` in wave 1.
* A second resume cannot be shown on a real continuation: Rust consumes the sender and Swift traps. The replay counts
  settlements instead.
* The contracts are modelled on nearby projects, but no product code runs here. A product is covered only after its own
  code is replayed.
