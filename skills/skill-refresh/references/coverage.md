# Check the reading queue

From the agent-mods checkout, use Node 22.1+ and its **checkout copy** of
[sweep.mjs](../scripts/sweep.mjs). It reads only the adjacent
[source list](sources.md) and optional standard input. It never fetches,
executes, installs or writes sources.

```sh
node skills/skill-refresh/scripts/sweep.mjs
```

The JSON array contains `{owner, kind, url}` in reading order. Each
`## [Name](https://…)` owns the following `- [Title](https://…)` readings.
Use the exact queued URL for the receipt even after redirects. Record the
final URL and revision in the note. A target marked `read` means its discovery
window was covered, not merely that a profile opened.

For a full sweep, build this object in memory and pipe it as JSON to
`node skills/skill-refresh/scripts/sweep.mjs --check`. No ledger file is
required. This partial example deliberately leaves most rows missing:

```json
{
  "extra": ["https://example.org/new-guide"],
  "receipts": [
    {"url":"https://x.com/poteto","status":"partial","note":"Latest stopped before the start date"},
    {"url":"https://example.org/new-guide","status":"blocked","note":"Login required"}
  ]
}
```

`extra` is the set of canonical URLs queued beyond the current list, including
user links and new discoveries. Resolve aliases before submitting. If a link
was promoted into the list, remove it from `extra`, not from the receipts.
Replace a partial row on successful retry. Keep one row per input URL.

Exit 0 means all queued URLs have `read` receipts with nonempty notes. Exit 1
with a report means missing, `partial` or `blocked` readings. Invalid ledger
or list format exits 2. Other execution errors are blockers. The checker
cannot attest to truth, search depth or evidence quality. Inspect those
separately. In `discover`, compare only the discovery targets and new leads
against their receipts by hand; never mark unread historical pins `read`.
