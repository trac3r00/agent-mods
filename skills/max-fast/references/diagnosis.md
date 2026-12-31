# Where does the time go?

Start with one operation and a comparable workload. State the versions,
time window, machines and number of usable runs. Use only approved records.
Exclude and count incomplete calls. Never scan homes or copy transcripts,
arguments, environment variables, billing records or tool output into a report.

## Tool waits

From a trace with actual start and end events, pair by run and call ID.
Deduplicate retransmitted events, not distinct parallel calls. Use a common
clock within each run. A request timestamp followed by the next chat message
is **not** a tool duration. If reliable spans are missing, report the gap
and propose timing a representative run instead.

Export a JSON array containing only these four fields per completed call.
Use local run numbers, non-sensitive tool labels (1 to 64 ASCII letters,
digits, `.`, `_`, `-`) and milliseconds. Write run IDs and times as unsigned
decimal integers up to 9007199254740991, without fractions or exponents.
This prevents rounding two runs into one. For example:

```json
[
  {"run":1,"tool":"build","startMs":0,"endMs":6000},
  {"run":1,"tool":"lint","startMs":1000,"endMs":3000},
  {"run":2,"tool":"lint","startMs":0,"endMs":500}
]
```

```sh
node <skill-dir>/scripts/measure.mjs waits timings.json
```

Use `-` for stdin. The command prints tool labels verbatim. Its format check
cannot detect private names or secrets in a valid label. Replace them with
aliases **before** export.

The example has 8,500 summed call-ms but only 6,500
`busyMs`: merge overlapping intervals within each run, exclude gaps, then
sum across runs. `overlapMs` is 2,000 ms with multiple calls in flight,
counted once even for three calls. Rank by `soloMs`: build 4,000, lint 500.
Two concurrent calls to the same tool also count as overlap. Bad input
exits 2, not a partial result.

This measures tool occupancy, **not** time the user was blocked. To identify
which calls coincided, check the intervals in the same run in the input.
The totals alone do not identify overlapping pairs. The agent
may have been doing other work. Inspect dependencies and the final result
before ranking a fix. For example, making lint instantaneous in run 1
wouldn't help if the caller must still wait for build. Don't pass a waits
report to `compare`; verify a proposed change on the original operation.

## Compute and runtime

- Separate enqueue, start, finish and useful result. Compare the same job
  across concurrency levels. Look for CPU saturation or throttling, peak
  memory versus the limit, paging, retries, cold caches and unavailable
  workers. Verify resource pressure against the slow intervals: an elapsed
  time alone cannot distinguish low capacity from waiting on the network.
- For a broad hunt, separate startup, rendering, network, database, memory
  and background work. Give independent reviewers disjoint hypotheses and
  the same baseline when useful. Have a skeptic try to disprove the leader.
  If the suspect accounts for 10% of a serial path, removing it entirely
  saves at most 10% there. Reconsider the design rather than promising 10x.
- On an authorized change, isolate one hypothesis at a time. Check large
  accounts, degraded networks, constrained devices and interrupted work
  where relevant. Reuse `stretch` for comparable timing and behavior checks.
  Revisit a stalled hunt only with new evidence and remaining budget.

## Cost per successful operation

Trace repeat queries, unused fields, cache misses, transfer bytes, logs and
jobs with no consumer. Count retries and failed attempts in the numerator.
Check freshness, isolation, error recovery and observability before claiming
that doing less work is safe. Challenge a proposal with a counterexample
before changing anything.

Use authorized rates and observed volume. Show units, fixed minimums, tiers,
the period and the fraction affected. Distinguish a smaller workload from a
smaller invoice. Ask for missing rates or report costs as unknown, never zero.
Report before/after or clearly labeled estimates, risk and the next check.
In a requested iterative hunt stop at the budget or two consecutive rounds
without a viable new candidate. Billing, auth, migrations, data removal,
publication and merging each require separate authorization.

Sources: Theo on [compute](https://x.com/theo/status/2136193755938222190),
[tool calls](https://x.com/theo/status/2136193757372686745),
[runtime](https://x.com/theo/status/2136193758953976207) and
[cost](https://x.com/theo/status/2136193763924226372).
