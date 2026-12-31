# Unified-TLA: contracts for six real products (wave 2)

This is an [experimental checker report](unified-tla.md#extended-checker-experiments).
The product command below is not part of the runner-onboarding branch.

Each folder in `formal/products/` binds one small model to code of a real product. `probe.ts` compiles or imports the
product's own files in a throwaway directory, runs the model's schedules on them and compares what happened. The
product folder is only read.

```sh
bun formal/products/OpenX32/probe.ts ~/Developer/OpenX32                 # probe only
bun run unified-TLA --product OpenX32                                    # model and probe
bun run unified-TLA --product OpenX32 --root /some/copy                  # another checkout
bun run unified-TLA --product OpenX32 --isolate                          # only mapped files, on a copy
```

The probe alone is not the product verdict: a pass needs the model and the probe. The explicit command gives the
probe 120 s and exits 0 only on `passed`; usage and thrown errors exit 2
([formal-products.ts](https://github.com/trac3r00/agent-mods/blob/25aa468c9c2952fdc6c9ab4c06a85184739e2b80/scripts/formal-products.ts)). Each folder's `contract.json` lists the files that count.
Hook limits, trust and caching are in [unified-tla.md](unified-tla.md#products); the other six products are in
[wave 3](unified-tla-products-wave3.md).

| Product | Product code that runs | Property | What a person notices if it breaks |
|---|---|---|---|
| church-transcribe | `Backlog` in `ct-desktop/src/backlog.rs` | Sound that the main computer has not confirmed stays in a playable file while the line is down. | Quitting the app offline loses part of the sermon. |
| opencua-browser | `ScreencastCoordinator` of the extension | Every frame of a wanted stream is acknowledged once, also after the debugger reconnects. | The recording freezes, because Chrome stops sending frames. |
| openusage | `ProviderRefreshDeadline` | A refresh answers once, and work past its deadline is cancelled. | The app crashes on a late provider, or old work keeps running. |
| open-wispr | `LocalCleanupWorker` | A late answer from a stopped helper never becomes the text of the next dictation. | The previous dictation is pasted instead of the new one. |
| OpenX32 | `Confirm` in `confirm.rs` | Once nothing is pending, the mute button shows the mixer's real value. A change is resent at most twice. | The screen says a channel is on while it is muted, or the app fights a person at the desk. |
| OpenPresenter | `Connection`, `parseLive` and `keyFor` of the Stream Deck plugin | When nothing is on its way, the keys show the slide that is on air, or none after a clear. Without a connection they say so. | The operator trusts a lit key while the screen is blank, or presses for a slide that is already up. |

## Weakened guards

`faults.ts` removes each guard twice: from the model, and from a copy of the product. The probe must fail on the copy.

| Product | Guard removed | Property that breaks |
|---|---|---|
| church-transcribe | `file-removed-on-reconnect`, `new-sound-not-written` | `undeliveredSoundIsOnDisk` |
| opencua-browser | `old-lease-ends-new-stream`, `one-ack-per-consumer` | `everyFrameIsAcknowledgedOnce` |
| openusage | `late-result-answers-again` | `answeredAtMostOnce`; the product traps on a second resume |
| openusage | `timed-out-work-keeps-running` | `timedOutWorkIsCancelled` |
| open-wispr | `old-helper-answers-new-dictation` | `answerBelongsToItsDictation` |
| open-wispr | `cancelled-helper-keeps-running` | `oneHelperAtATime` |
| OpenX32 | `stale-reply-settles-new-press` | `settledScreenMatchesMixer` |
| OpenX32 | `resends-without-limit` | `resendsAreBounded` |
| OpenPresenter | `old-line-revives-the-deck` | `deckIsOfflineWithoutLine` |
| OpenPresenter | `key-stays-lit-after-clear` | `settledDeckShowsWhatIsOnAir` |

## Schedules

* Every transition of the model, by its shortest path.
* A longer schedule for each transition into a state that is already known. The model forgets how it got there, but the
  product may not: without these, removing the lease guard in `ScreencastCoordinator` went unnoticed.
* The schedule that exposes each weakened guard.
* Counterexamples in `UNIFIED_TLA_TRACES`. A trace of another model, an empty one or an unknown step is an error.

The last line of a probe is JSON. `passed` has exit code 0, `failed` 1, and `unsupported` 2: a mapped file or a
compiler is missing. Only `passed` is a pass.

## Time

The automatic hook gives a probe 5 seconds. Times on a busy M1 Pro (load 15) with one job at low priority:

| Product | Seconds | Where the time goes |
|---|---|---|
| OpenPresenter, opencua-browser | 0.2 to 0.4 | bundling or importing |
| OpenX32 | 1.7 | `rustc` on the product files; it was 5 to 10 with serde from Cargo |
| church-transcribe | 4.0 | writing recordings; it was 7 before schedules shared their runs. An unoptimized build is slower |
| openusage, open-wispr | 4.0 to 4.1 | `swiftc`; a slower host can pass the limit, and the hook then reports `deferred` |

## Tests

```sh
bun test ./test/formal-products-wave2.test.ts                               # models, traces and refusals, no product needed
WAVE2_PRODUCTS=~/Developer bun test ./test/formal-products-wave2.test.ts    # adds TLC, the products and their broken copies
```

Without `WAVE2_PRODUCTS` the product tests report as skipped, because another machine has neither the products nor
their compilers.

## What stands in for the rest of the product

* church-transcribe: the macros of `tracing`. The driver plays the network and the main computer.
* opencua-browser: Chrome's debugger connection.
* openusage: a provider that ignores cancellation.
* open-wispr: the helper process. `WhisperWorkerSubprocess`, which starts the real one, is compiled but not run.
* OpenX32: serde. `boundary.rs` has the few operations of `serde_json::Value` that `confirm.rs` and its tables use, and
  stops the run if the checked logic builds or serializes JSON. The derives become empty. The mixer, the network and the glue of `engine.rs`. The driver repeats how `on_packet` and `verify` use
  `Confirm`, so a mistake in that glue is not found.
* OpenPresenter: the app itself, its events socket, HTTP and the timers. The plugin's files are bundled unchanged, only
  their `ws` package is replaced. The app's own rules for selecting and clearing (`op-core/src/live.rs`) do not run:
  that needs a build of all of op-core.

## Bounds

* Three chunks and two reconnects; two debugger attachments with two frames each; two refreshes; two dictations; one
  mute button and one open question; one presentation with two slides, a third added once, and one event on its way.
* Real time is used only for openusage's deadline. OpenX32 and OpenPresenter get their clock from the driver.
* Not covered: `fsync` and power loss, OpenX32's faders, link partners, silent mixers and gaps, the heartbeat, slide
  pictures and other keys of the Stream Deck plugin, and the 90 and 120 second limits of open-wispr.
* A passing probe speaks for the listed files in their current state, not for the whole app.
* The timings above are one recorded measurement. The 2026-12-31 source check of this page ran no probe or test and
  did not read the product checkouts.
