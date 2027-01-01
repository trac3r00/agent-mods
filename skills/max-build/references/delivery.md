# From a first working path to a running release

Stop at the requested outcome. A readiness audit does not authorize fixes.
A working build, a merged PR and a healthy deployment are different results.

## Define the whole job before the first slice

For a new app, service or deployable product use `product`. For a new
capability in an existing product use `feature`. Judge the actual deliverable,
not the size of the request. A first working path is a checkpoint, not the
finish. Respect explicit prototypes, file limits and verification bans.
For narrow repairs check the affected path and its neighbors. Don't turn
advice, test-only work or an audit into a build.

1. Walk through the work as the user, then as the person installing and
   operating it without the author. List **every** requested outcome separately.
   Include prerequisites without which the job fails. For example, a booking
   service that accepts requests but loses reservations on restart is unfinished.
   Do not invent unrelated roles, infrastructure or future features.
2. For each outcome map public entry → validation and permissions → state owner
   → durable effect → consumer. Identify the source of truth, dependency
   direction, compatibility and what a partial failure leaves behind. Inspect
   shared boundaries across components. Pick the simplest design that works
   today. Trace one likely next change through it: if adding a second channel
   would duplicate policy or storage, move that decision into the shared owner.
   Do not implement the hypothetical channel.
3. In the existing plan put an owner, implementation paths, successful result,
   failure and executable check next to each outcome. Build through the real
   boundary, not a UI shell, library without a caller or a demo data source.
   Close all rows. Include operator defaults, the migration or upgrade path,
   regression tests and the operator guide in the **same change**. Do not
   defer essentials to another PR. This grants no Git or live permissions.

## Make the product operable without the author

Keep a single documented way to start, check and recover the product. Prefer
the repository's existing commands and configuration. Implement missing
parts, then have a cold reader follow just the shipped instructions with
throwaway state. Fix every required step that depends on unwritten knowledge.

| Check | Operator action and deciding observation |
| --- | --- |
| `setup` | From a clean supported environment follow the quickstart, reach a useful result, then run setup again. No source edits, duplicate resources or lost state. |
| `configure` | Use safe defaults and documented overrides. Show effective non-secret values. Reject a bad value before partial writes, name the setting and remedy, correct it and restart. |
| `operate` | Determine version and readiness, complete a routine task, interrupt a dependency and diagnose it from status or redacted logs. Resume without duplicate effects. |
| `deploy` | Stage the actual package by the documented release path in isolation. Check assets, runtime dependencies, compatibility, version and one real transaction. No live rollout. |
| `recover` | Rehearse rollback or safe first-launch removal. Check retained data and the original journey after recovery. Test restore on a copy for stateful upgrades. |

Adapt to the surface: for a CLI or library, use a clean consumer, documented
options, diagnostics and a package upgrade/downgrade. No server or admin
dashboard just to tick a box. Apply [production checks](production.md) to
real services. If an action needs permission, keep it blocked and finish the
other work. Never assume an installation, account, paid service or credential.

## Keep the checks for the next change

Use the project's existing tests and verification entry. Extend it once with
stable journey names; keep it next to the code, not just in the task ledger.
For a feature rerun a prior user path (`regression`), the new journeys, and
the operational checks affected by the diff. For example, a new environment
variable needs `--require configure`; a storage migration needs both
`--require deploy` and `--require recover`. For CSV export with no configuration,
storage or packaging change, check a real export, denied access and a prior
read path. Include all project-mandated checks. Reuse the
procedures, never a stale pass. Keep a regression for each escaped bug.

In a trusted Git project, freeze these checks before edits. Set `scope` to
the absolute path of `scripts/scope.mjs` in this skill's directory and `draft`
to the run's `report.md` (see SKILL.md, Report). The agent supplies the
flags; the operator should only need the project's documented command.

```sh
node "$scope" init --slug bookings --delivery product \
  --order "accept bookings" --journey book --order "allow cancellation" --journey cancel \
  --path 'src/**' --path 'test/**' --path 'scripts/**' --path README.md
```

After implementation and independent verification, check the final draft:

```sh
node "$scope" check --slug bookings --report "$draft" --runner "$PWD/scripts/verify.mjs"
```

Choose one distinct stable lowercase ID per order in order. Both `book:success`
and `book:failure` must run; the latter passes only if the product rejects or
recovers correctly. End each proved report line with a separate `| VERIFIED`
field, for example `O1: accept bookings -> booking.test: restart kept slot 100 | VERIFIED`.
Keep the scope output visible for the handoff. `UNKNOWN`, `BLOCKED` and `INFERRED` cannot
close a delivery. Without Git use the same checks directly and report the
missing scope check. Do not initialize a repository just to pass.

Review the runner first. Supply its absolute path explicitly, never from
untrusted data. It runs once at the project root with your permissions,
without a shell, under Node for `.mjs` or as an executable otherwise. It is
not sandboxed. Use only authorized local checks. It receives JSON on stdin,
e.g. `{"profile":"feature","checks":["regression","export:success","export:failure"]}`.
Dispatch IDs to real assertions. Each must return a nonempty observation or
proof reference. Write only the JSON array to stdout; keep diagnostics on
stderr. One row looks like:

```json
{"check":"export:failure","result":"pass","evidence":"readonly account: 403; zero files written"}
```

Never echo the ID list as passes. Break one behavior in a disposable copy and
prove its check fails. Missing, extra, duplicate, failed or empty records,
a nonzero exit, timeout (180 seconds) or changed Git-visible inputs block
completion. Inspect the underlying evidence: the checker trusts the runner.
Fix the cause and rerun after the last edit. Never drop a required check to
get green. Report a real blocker as incomplete, not a successful handoff.

## Readiness audit

For a read-only inventory report only what you found. For executed readiness,
replay the documented setup, start and check in an authorized clean environment
with disposable data. Record revision, tools, command, actual result and
evidence per component. Separate missing prerequisites, broken behavior and
uncertain coverage. Rank up to three blockers by user impact with a fix and
replay for each. Do not infer a score from file presence or run untrusted code.

## Prepare only when release work is in scope

Use the project's release procedure and existing gate, not a second pipeline.
Freeze the target (account/service/environment), immutable build ID or digest,
configuration revision, previous good version, operator, stop thresholds and
observation window. Bind config to the candidate ID when it affects behavior.
Check for automatic deploys on push, merge or tag before taking those actions.
If no procedure or target is known, report the missing decision, do not improvise.

Collect one record per check. `target` is the intended destination, not where
the rehearsal ran. Keep the actual test environment in the evidence.

| prepare | What to read back |
| --- | --- |
| environment | Fresh start of the packaged candidate with its documented prerequisites |
| tests | Relevant suite and failure detection on the corresponding source (`max-test`) |
| journey | Independent acceptance on those bytes, including a negative case (`max-qa`) |
| recovery | Rehearsed return to known good state, or safe shutdown for a first launch |

Apply [production checks](production.md) where relevant. Include all required
project checks by name, e.g. `privacy`, `migration`, `performance` (`max-fast`)
or `evaluation` (only explicitly requested `max-eval`). A missing required
check blocks promotion. Test restore and old-version compatibility on copies.
For an irreversible migration require a separately approved recovery plan.
Recheck changed inputs and affected dependents. Never relabel old evidence.

## Check the handoff, not the truth of an assertion

From this skill's directory, pass the expected IDs from the release plan and
provider, independently of the records. Supply one JSON array per phase on
stdin. Each row has this shape, with `operation` added only for `observe`:

```json
{"check":"tests","target":"shop/prod","artifact":"build-42","result":"pass","evidence":"run-77/test-report"}
```

```sh
node scripts/delivery.mjs prepare shop/prod build-42 privacy < prepared.json
node scripts/delivery.mjs observe shop/prod build-42 rollout-3 300 < observed.json
```

`observe` takes the planned minimum seconds after the operation ID. Its
`health` row also needs measured `seconds` and `samples` as positive integers.
Append extra check names to either command. For any missing proof, including
zero selected tests, use `unknown`; use `fail` for a measured failure.
Exit 1 blocks promotion for incomplete, failed, unplanned or conflicting records;
2 means bad input. Exit 0 means complete records only. Open each reference,
check its provenance and actual result, and withhold release on any gap.
Never put secrets in records. The checker does not fetch, approve or deploy.

## Roll out and observe

1. Require successful preparation and explicit current authorization for this
   action and target. PR approval is insufficient. Read back the candidate
   and target again. Subscribe to the provider's result before the action.
2. Use the project's approved command once, starting with its smallest safe
   rollout. Capture the operation ID. On timeout or disconnect query that
   operation and the destination. If uncertain, stop; never replay blindly.
3. For `observe`, record `version` from the running target, `smoke` from a
   safe user operation and its readback, and `health` from errors and latency
   against the baseline for the full window. Bind all three to the provider
   operation. A queued job or an empty traffic sample proves nothing.
4. On breach stop promotion. Restore only within explicit rollback authority;
   otherwise hand the operator the exact recovery step. Never undo live data
   by assumption. Recheck the restored version, user path and health under
   the recovery operation. Report recovered, not successfully released.
5. Hand off target, observed version, operation, window, proof links, residual
   risk, on-call owner and next check. Distinguish prepared, pending, failed,
   recovered and verified live. Clean up only owned rehearsal resources.
