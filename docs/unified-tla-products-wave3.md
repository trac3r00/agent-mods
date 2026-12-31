# unified-TLA product checks, wave 3

This is an [experimental checker report](unified-tla.md#extended-checker-experiments).
The product command below is not part of the runner-onboarding branch.

Six probes run code from real projects with synthetic input. The product is only read. Nothing is installed, and no
app, account or device is used.

```sh
bun scripts/formal.ts --product praise-rm                        # bounded model, then the probe
bun formal/products/bop/faults.ts praise-rm ~/Developer/praise-rm  # weaken one guard at a time in a temporary copy
```

The first command exits 0 only on `passed`, gives the probe 120 s and also takes `--root PATH`, `--isolate`
or `--fresh` ([formal-products.ts](https://github.com/trac3r00/agent-mods/blob/25aa468c9c2952fdc6c9ab4c06a85184739e2b80/scripts/formal-products.ts); `--root` and `--isolate` exclude each other).
The second takes a product id and checkout path, and changes only a temporary copy
([faults.ts](https://github.com/trac3r00/agent-mods/blob/25aa468c9c2952fdc6c9ab4c06a85184739e2b80/formal/products/bop/faults.ts)). Hook limits and trust are in
[unified-tla.md](unified-tla.md#products); see also [wave 2](unified-tla-products-wave2.md) and the
[framework contracts](unified-tla-wave3.md).

Run a product on its own host. `bop-gadget-sdk`, `agent-memory-platform` and `vw` are in `~/src` on bob-mini.

## What is checked

| Product | Real code that runs | Property | Distinct states |
|---|---|---|---|
| praise-rm | `createSetlist`, `logSetlistActivity` | A created setlist exists and is listed, and a failed service link never hides it | 81 |
| Chodae-Control | the whole `inject.js` | No save goes out before a three second review, and none after Cancel or Escape | 457 |
| bop | `emitCapability`, `releaseHeld`, `CapabilityRecords` | A message is said at most once across restarts and lost receipts, and never in quiet hours | 150 |
| bop-gadget-sdk | all of `omo_chat_gateway.c`, `run_turn` from `main/voice.c` | An accepted voice turn is always answered, with its own events only | 143 |
| agent-memory-platform | `createAttemptStore`, lease takeover, budgets, the SQL schema | Only the current lease can send a heartbeat or a result | 243 |
| vw | `TwoFactorIncomplete`, `process_incomplete_2fa_logins` | Repeated sign-ins never postpone the unfinished login notice, and each login is reported at most once | 322 |

Bounds: 3 submissions; 3 save requests; 1 message with 2 restarts; a queue of 8 with unlimited turns; 3 attempts by
2 workers; 4 sign-ins of one device.

## If a property breaks, the user sees

- **praise-rm:** an error although the setlist was made, or a new setlist missing from the list.
- **Chodae-Control:** a sermon or bulletin published or deleted without the promised review.
- **bop:** the same notice twice after a restart, or a message at night.
- **bop-gadget-sdk:** the device keeps waiting after the answer ended, or shows an error from an earlier press.
- **agent-memory-platform:** a worker that lost its job overwrites the result of the worker that took over.
- **vw:** someone with a stolen password delays the warning mail by signing in again and again.

## How a probe decides

1. It replays each schedule in `UNIFIED_TLA_TRACES` on the product and judges the properties on the product's own state.
2. It runs fixed and seeded random schedules on the product and the model together. Any difference fails.
3. Every action must change the observed state at least once. An unknown step fails.

`faults.json` lists 13 guards. With one guard removed from a temporary copy, the probe must fail with exactly the listed
property and schedule. Each model is also checked with one guard removed, so its properties can fail too. `test/formal-products-wave3.test.ts` runs without any product. Set `WAVE3_PRODUCTS=1` to add the
guards of the products on this host.

## Problems found in the products

These are reported in the probe's evidence and do not fail it, because the property above still holds. Nothing was changed.

- **praise-rm:** after a failed service link the caller gets the same answer as after a complete save, so nobody learns that the service has no setlist. A retry after a lost response makes a second setlist.
- **Chodae-Control:** for ten seconds after a confirmed save, a different save from the page's own script goes out without a review. The README promises one for every save.
- **bop:** a restart after a message is admitted and before it is posted loses that message. The record stays `admitted`. This follows from the rule never to repeat a send.
- **bop-gadget-sdk:** each voice turn refused in a row leaves one error in the queue. The eighth refusal reads an error from four turns earlier, and its own last error is dropped. An accepted turn clears the queue.

## Replaced at the boundary

- **praise-rm:** Supabase, the Next.js cache, the id generator and the audit insert.
- **Chodae-Control:** the page, its forms, timers and the network. No browser runs.
- **bop:** the attention gate, the messenger, corrections, output filters and the receipt budget.
- **bop-gadget-sdk:** FreeRTOS, the link, audio, the display and Wi-Fi. This is a Mac build, not firmware.
- **agent-memory-platform:** input parsing, sign-in, session validation and goal evidence.
- **vw:** Diesel, SQL, the clock, users and the mail server. Migrations and real database behavior are not covered.

Only safety is checked. Nothing here shows that a message, a retry or a notice eventually arrives.

The state counts and product findings are recorded results. On 2026-12-31 the six `faults.json` files held
13 entries in total, as stated above. No probe or test was run and no product checkout was read for that check,
so confirm a finding against the current product before acting on it.

Tools: Bun for all six, `clang` for bop-gadget-sdk, `rustc` 1.88 or newer for vw. A missing tool or source is reported
as `unsupported` with exit 2, never as a pass.
