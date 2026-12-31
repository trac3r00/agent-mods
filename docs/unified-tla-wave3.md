# unified-TLA wave 3: framework contracts

This is an [experimental checker report](unified-tla.md#extended-checker-experiments).
For the local model and CLI, use [the checkout example](unified-tla.md#run-in-this-checkout).

Four small models for order-sensitive code in common frameworks. Each has a synthetic fixture
(promises, port listeners, a bounded queue) that follows the same schedule as the model.
They describe a contract to copy, not a proof of any existing app.

| Model | Contract | Bounds | Distinct states |
|---|---|---|---|
| `formal/wave3/next-partial-success.tla.ts` | One item per idempotency key; "partial", "failed" and "unknown" stay distinct | 1 key, 3 attempts | 49 |
| `formal/wave3/extension-port.tla.ts` | A stale port or worker event cannot change current state; a request settles once | 3 ports, 3 workers, 1 request at a time | 1592 |
| `formal/wave3/tauri-ipc.tla.ts` | Only the latest reply reaches a mounted window; exit drains work or records a timeout | 3 generations, 2 replies in flight, 1 work session | 688 |
| `formal/wave3/esp-turn-queue.tla.ts` | A turn's terminal event is never dropped; no event of a former turn answers this one | queue of 8, 1 task, unlimited turns | 255 |

## Use

```sh
bun test ./test/formal-wave3-esp.test.ts   # or -next, -extension, -tauri
```

Each file runs these checks:

- 3000 fixed random schedules of 40 steps. The fixture must match the model after every step, and every action must take effect at least once.
- One schedule per weakened guard. Without the guard it breaks the named property; with it the same schedule is safe.
- TLA-ts on the contract, then on each weakened copy. Its counterexample is replayed on the fixture. These tests skip when tla-ts isn't installed.
- Any counterexample in `UNIFIED_TLA_TRACES` for that model. An unknown step fails the test.

The TLA-ts tests use `OMO_TLA_BIN` or the managed `tla-ts` installation
([harness.ts](https://github.com/trac3r00/agent-mods/blob/25aa468c9c2952fdc6c9ab4c06a85184739e2b80/formal/wave3/harness.ts)). A run with skips has checked the fixture, not the model.

The models can also run through `bun run unified-TLA --replay --changed formal/wave3/<model>.tla.ts`;
each has a Bun replay in [formal/models.json](../formal/models.json). The listed sources are the model,
`harness.ts` and `src/modules/intelligence/formal-trace.ts`. An edit to a test file (which holds the
fixture) alone selects nothing, so run that test directly. See [unified-tla.md](unified-tla.md).

To apply a contract, replace the fixture with an adapter around your own code and keep the action names.
`formal/wave3/harness.ts` holds the shared part.
[Product checks](unified-tla-products-wave3.md) do this for six real projects.

## Reading the models

- `next-partial-success`: `listed` is what the user sees after revalidation. `uncertain` remembers a lost or partial answer.
- `extension-port`: `open` and `encoding` are what the browser really does. `live` and `active` are what the extension believes.
- `tauri-ipc`: a request carries the `generation` it was sent with. The backend outlives the window.
- `esp-turn-queue`: `stale` counts events a former turn left at the front. A terminal event is always the last of its turn.

## What the contracts say

**Next.js and Supabase.** A failed link after a successful insert is a valid outcome: the item exists.
Report it as `partial`, revalidate the list, and let a retry with the same key reuse the item.
After a lost response the client cannot claim that nothing was created, even if the retry is rejected.
The key needs a unique constraint in the database; the model treats insert-or-reuse as one atomic step.

**Chrome extension.** Compare the port and the worker with the current ones before acting on their events.
On disconnect, settle or resend every pending request. Resend only idempotent commands, once.
A lost `start` is reported as lost, because it may have run.

**Tauri.** A reply needs the current generation and a mounted window. Closing the window does not stop
backend work. After an exit request, a start that is still opening must not begin to run.

**ESP-IDF.** A zero-wait send may drop an event, so the largest burst has to fit in the queue.
Reset the queue before a turn's first event, including the error for a refused turn.

## Is queue saturation reachable?

This follows `omo_chat_gateway.c` in bop-gadget-sdk at `6d7ddd3e`. The product check compiles that file and the caller
in `main/voice.c` on a Mac and confirms both answers below. Neither ran on hardware.

- **Normal turns: no.** The model allows a peak of 5 of 8: SENT, HEARD, REPLY, one caption and DONE. Five slots pass the check; four lose DONE.
- **Refused turns: yes, in one caller.** `omo_hatch_turn_begin` reports a refusal before it reaches `xQueueReset`.
  In `main/voice.c`, `run_turn` still calls `omo_hatch_turn_end`, which adds a second error, and `reply` returns after the first.
  Each refused turn therefore leaves one event. The eighth in a row drops its last error.
- **Effect.** The caller still receives an error, but from the second refusal on it is an older one. An accepted turn or a cancel clears the queue.
  `omo_voice.c` cancels after an error in its send and record paths, so this sequence does not normally build up there.

## Limits

- Safety only. Nothing here shows that a reply, a retry or an exit eventually happens.
- The fixtures are TypeScript. Real Supabase, Chrome, Tauri and FreeRTOS behavior is assumed, not tested.
- Row-level security, several tabs, concurrent submits with one key, several live sessions and interrupt-context sends are outside the models.
- The state counts and the product finding (`bop-gadget-sdk` at `6d7ddd3e`) are recorded results. The 2026-12-31
  source check of this page ran no model or test and did not look at the product again.
