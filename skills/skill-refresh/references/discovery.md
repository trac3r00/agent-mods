# Finding the next useful source

## Choose the window

Use one UTC cutoff for the run. Search back 90 days by default. If the last
completed sweep was earlier, extend back to it to close the gap. On first
review of a new person or project, search a full calendar year. With no
reliable prior coverage, treat it as new. A user-provided date range wins.
Keep the all-time topic pass separate; if the user limits **all** discovery
to a period, honor that and label it. Record the query, oldest result reached,
page boundary, and gaps. A top-results page isn't an archive.

## Search beyond the names

Start with the user's focus. Without one, cover all the rows. Search for
worked examples, failures, counterexamples and revisions, not just positive
recommendations. Use the author's language as well as English. A keyword is
a way to find an experiment, not a rule to install.

| Decision to improve | Search terms, without a date filter | Possible owner |
| --- | --- | --- |
| What should the agent build? | spec-driven development, agentic software engineering, software factories, prototype, requirement interview | max-build |
| Which information should survive? | context engineering, context compaction, agent memory, handoff, lost context | reorient, max-build |
| Which work can run independently? | harness engineering, agent orchestration, parallel agents, long-running agents, autonomous coding, interrupted tools | orchestrations, swarm, watcher |
| How can we tell it worked? | self-verification, test-driven development, regressions, QA, flaky tests | max-test, max-qa |
| What would disprove a claimed gain? | evals, hillclimbing, judge bias, held-out tasks, failed replications | max-eval |
| What can be removed? | code simplification, AI slop prevention, token efficiency, prompt caching | max-fast, max-build |

For example, pair `from:trq212 "prompt caching"` with an unaffiliated search
for `prompt caching invalidation failures`. Follow a result to the changed
prefix or benchmark. Ask whether the advice still works when tools or
permissions change. For `max-test`, contrast the TDD experiment referenced
by Martin Fowler with a real bug that slipped through a green suite.

## Work each channel

1. **X:** visit each profile, Latest, replies and articles. Search
   `from:HANDLE since:YYYY-MM-DD until:YYYY-MM-DD` using the day after the
   cutoff as the exclusive end, then filter to the exact window. Follow
   continuations, replies that correct the author, quotes and credited
   collaborators. Open the original instead of relying on its preview.
   **Threads:** resolve share links to the author's public permalink without
   tracking parameters. Check the author, post time and sequence counter;
   a quoted post can have its own counter. For a series, reconcile all parts
   including the introduction and source links. Keep the author's tip numbers
   distinct from post positions. Check cited guides and decisive media before
   attributing claims. A visible collection is not a year of profile coverage.
2. **GitHub:** derive distinct `owner/repo` roots from every GitHub link
   in the list. Use the host's GitHub reader. Inspect the default branch,
   `SKILL.md`, `AGENTS.md`, `CLAUDE.md`, linked scripts, examples and relevant
   recent changes. Record the commit. Compare pinned snapshots with current
   practice; don't silently turn historical pins into moving links.
3. **First-party docs and engineering blogs:** check version, supported
   surface, prerequisites, the actual example and later corrections. Separate
   a provider's defaults from portable ideas. Follow credited authors to
   their own writing.
4. **Talks:** inspect the presentation, timestamped transcript and significant
   visuals or demo. Verify the speaker and linked repo. Missing decisive
   media means partial, not a recommendation from the title.
5. **Research:** read the paper beyond the abstract. Check task, controls,
   model and tool versions, data leakage, limitations and negative results.
   Don't transfer a benchmark number to this checkout.
6. **Hacker News and Reddit:** look for reproducible failures and dissent.
   Trace a claim to its primary evidence. Record a forum anecdote as such,
   not as independent validation. Do not collect private conversations.

In `deep`, additionally follow each promising idea back to its earliest
available version and forward to a correction, successor or independent
replication. Inspect the implementing diff and its tests when available.
Search collaborators' archives beyond the normal window. Record where the
trail ends, including "no replication found". Do not just increase the
number of search hits.

## Expand with a stopping rule

Follow a new author one hop from a seed (two in `deep`). Always finish a
thread and resolve the primary work behind a claim; the hop limit applies
to expanding the roster, not reading evidence. Stop at visited identities
or the hop limit. Count cross-posts once. Carry further leads separately,
never as completed checks. If access, time or rate limits intervene, record
the unvisited range and report partial rather than shrinking the denominator.

Verify identity from the profile and the actual byline, official project
link or repository ownership. Require at least one accessible concrete
technique, a local decision it affects, and a way to test it. Keep uncertain
identities and promotions out of the permanent list. In a write-enabled run,
add qualifying people and works even if the advice is already covered but
the source provides a distinct example worth revisiting.

## Divide reading, not authority

The lead owns the queue, scope, evidence decisions, edits and final checks.
For broad independent reading, use the host's permitted orchestration and
live placement rules. Assign disjoint public URL groups to available readers
with the window, topic, receipt format and a read-only stop. No recursive
dispatch. Keep signed-in browsing, private inputs and restricted skills local.
Never transfer a checkout, credentials or session history for public research.
If a runner needs such a transfer, permission is missing or capacity is busy,
read locally in bounded batches. Respect a pinned destination and report a
blocker instead of rerouting it. No paid lanes or installs.

Merge by canonical URL, not worker count. Check the returned URLs, revision,
observation and gaps. The lead reopens every source used to justify a change
and adjudicates conflicts against the same before/after request. A worker's
completion message alone is not a receipt.
