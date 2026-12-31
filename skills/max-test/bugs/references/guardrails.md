# Which regressions would our checks have caught?

[Boris Cherny's brownfield prompt](https://x.com/bcherny/status/2136639215517786301)
suggests measuring prevention on past bugs. The target is not a pass threshold.
We can measure detection on replays, not prove a release would have been safe.

## Freeze the population before choosing the checks

1. Use [the bug ledger](../MODE.md#1-build-the-bug-ledger). Fix the component,
   dates and evidence sources. Give each incident one ID, even if it has an
   issue, revert and several follow-ups. Record exclusions with reasons.
   Keep untestable bugs and missing replays in `bugs`. Say what history is
   inaccessible. Don't extend access or change the repository for an audit.
2. For each candidate, find the earliest cheap check that could reject the
   wrong behavior: type constraint, lint rule, then a behavioral test where
   needed. Verify the actual target and CI configuration would run it.
   Compare a proposal against today's checks on the same inventory. Never
   present a proposed rule as active. Distinguish a check that now detects
   a regression from one that actually existed when it shipped.
3. Reuse reviewed evidence or, when permitted, replay in a disposable copy
   with the same check version and command. Keep the command, revision,
   diagnostic and control results in the private ledger. Prefer a different
   bug family or later time window for validation after tuning. Report that
   separately from the cases that inspired a rule.

## Score evidence offline

Give each check revision a distinct ID. For each bug/check pair use one
row with three outcomes:

- `before`: `caught` only if the check rejected the old fault for the
  intended reason; `missed` if it ran and accepted it; otherwise `unknown`.
  Missing imports, timeouts and unrelated errors are not catches.
- `fixed` and `neighbor`: `pass` if the same check accepts the fix and a
  nearby legal case, respectively; `fail` for a false alarm; `unknown` if
  not established. Conflicting repeats stay unknown until resolved.

Example: the lint rejects valid empty input, so none of its catches count.
The independent test still catches `retry`. There is no replay for `old`.

```json
{
  "bugs": ["retry", "empty", "old"],
  "replays": [
    {"bug":"retry","check":"lint","before":"caught","fixed":"pass","neighbor":"pass"},
    {"bug":"retry","check":"test","before":"caught","fixed":"pass","neighbor":"pass"},
    {"bug":"empty","check":"lint","before":"caught","fixed":"pass","neighbor":"fail"}
  ]
}
```

```sh
node <skill-dir>/scripts/guardrails.mjs ledger.json
```

`<skill-dir>` is the **max-test** folder. Use `-` for stdin. Provide only
the fields shown and non-sensitive IDs (1 to 80 ASCII letters, digits, dots,
underscores or hyphens, starting with a letter or digit). IDs appear in
output. The helper reads JSON only. It does not run checks or authenticate
evidence. Empty inventories, unknown bugs, duplicate fields, IDs or pairs, invalid
outcomes and extra fields exit 2 with no partial report. Exit 0 means the
report was computed, not that the checks are sufficient.

The example covers **1/3 (33.33%)**. Count each bug once across qualifying
checks. `uncovered` includes every bug without proof. `unplayed` is the
subset with no row at all. `blockedBy` lists false alarms that disqualify
a check across the inventory. An unknown outcome gives that row no credit.
`unique` counts incidents that only this check caught. Zero unique catches
doesn't justify deleting a check. Percentages truncate to two decimal places.

Report the counts, a missed example and the cheapest next experiment. When
comparing versions, show both newly caught and lost incidents, not just the
net change. Do not change CI policy, publish or start a tuning loop on the
strength of a percentage.
