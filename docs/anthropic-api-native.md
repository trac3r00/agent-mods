# Regular Anthropic API setup

Use the regular **Anthropic** API-key login, provider ID `anthropic`.
This is different from Claude subscription login (`anthropic-subscription`).
No separate `anthropic-api` provider or managed policy is needed.

Jump to: [keys](#multiple-keys), [billing and automatic switching](#billing-and-automatic-switching),
[cache](#cache-and-request-efficiency), [verification](#acceptance-checks),
[troubleshooting](#troubleshooting). The login, pin and cache behavior below belongs to
the host; the automatic switching belongs to the agent-mods `usage` module
([`subscription-fallback.ts`](../src/modules/usage/subscription-fallback.ts)).

## Multiple keys

Run `/login`, select API-key sign-in and Anthropic, and enter a key.
Repeat for each additional key. Native login appends credential slots rather
than replacing sibling API keys. List the actual IDs before pinning:

```text
/account anthropic list
/account anthropic pin login-2
/account anthropic unpin
```

The first slot is normally `default`, followed by `login-2`, and so on.
Native credential rotation handles eligible account failures before output
starts. A request-level API-key override bypasses the pool, as does explicitly
disabling credential rotation. Keep one conversation on its native affinity
slot instead of round-robin switching keys on every request.

## Billing and automatic switching

With the `usage` module enabled, the provider you chose is not fixed. It is checked
when a turn starts:

- A session on `anthropic` moves to the same model on a signed-in
  `anthropic-subscription` unless every subscription account is freshly read as spent. A model picked by hand in that
  session is not moved this way, and `"preferSubscription": false` in
  `<agentDir>/agent-mods/usage/config.json` turns this direction off.
- A session on `anthropic-subscription` moves to a paid API with a stored key once
  every subscription account is freshly proven spent (also after a turn that fails with
  an account error). `preferSubscription` does not stop this direction. The lane still
  tries a registered `anthropic-api` provider first, then `anthropic`.

If an API key must never be billed without a manual choice, do not leave it stored next
to a subscription login while `usage` is on. The configured API spend cap still applies.
Switches are announced in the UI and recorded as usage events.

## Cache and request efficiency

The native Anthropic transport already places cache breakpoints on reusable
tools, system instructions and conversation prefixes. Short retention is the
default; `cacheRetention: "none"` disables cache markers and `"long"` requests
one-hour retention on supported direct Anthropic models.

Use native `models.json` model overrides to opt into long retention without
replacing the catalog or adding credentials to model configuration:

```json
{
  "providers": {
    "anthropic": {
      "modelOverrides": {
        "claude-opus-5-5": {
          "cacheRetention": "long"
        }
      }
    }
  }
}
```

Long retention is not universally cheaper: one-hour cache writes cost more.
Choose it for reused prefixes and longer gaps, not as a blanket paid upgrade.
Keep tools and the reusable system prefix stable. Native cache-read and
cache-write usage counters show whether caching actually occurred; a cache
marker alone does not guarantee a hit.

Keep native thinking/effort and output limits explicit for the workload.
Supported request body fields can use native `extraBody`; do not override
messages, tools, authentication or streaming protocol fields. Do not enable
paid fast mode, hidden model fallback, or background cache-warming requests
just to claim efficiency.

## Acceptance checks

What the current tree tests is in
[`test/anthropic-native-support.test.ts`](../test/anthropic-native-support.test.ts):
stored-account listing, pin precedence, blocked-pin handling, fallback to another
eligible account (and none when account fallback is disabled) and native catalog
exposure, all with fixture credentials. The lane switching above is covered by
[`test/usage-pool.test.ts`](../test/usage-pool.test.ts). For a change in either area:

```sh
bun test test/anthropic-native-support.test.ts test/usage-pool.test.ts
```

The login and cache request-builder tests (`test/anthropic-api-accounts.test.ts`,
`test/anthropic-api-cache.test.ts`) were removed in commit `72f0ee5`. The criteria
below record what was accepted at removal time; login retention and cache markers are
not re-verified by the current suite.

- Repeated actual `ModelRuntime.login("anthropic", "api_key", ...)` calls retain
  both fake keys in in-memory storage and leave all native models available.
- Native account pinning selects the requested key; eligible pre-output failure
  rotates to another key through the existing credential pool.
- Native request-builder tests check short/long/disabled cache markers, reusable
  prefix placement and supported request options without network calls.
- Compiler, build and repository checks pass. No live credentials or settings
  are changed by these checks; no billed request is made.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Requests use the subscription, not your key | Automatic switching above. Pick the `anthropic` model by hand, or set `preferSubscription` to `false`. |
| Requests moved to a paid API | Every subscription account was read as spent. Check `/usage`; it switches back when quota returns, unless you picked another model. |
| A pinned key is not used | Run `/account anthropic list` and pin an ID it prints. A request-level key or disabled rotation bypasses the pool. |
| No cache reads | Confirm the prefix and tools are unchanged and retention is not `"none"`; read the native cache-read/write counters, not the markers. |

## Ownership and companion upstream work

This removal changes agent-mods only. The contract tests exercise the already
installed host with fake credentials and injected request attempts; they do not
install or patch native provider behavior. Host-version compatibility must be
checked against the QA receipt for this worktree.

Login menu, duplicate-key detection and account-naming improvements are pending
in [upstream senpi PR #4209](https://github.com/code-yeongyu/senpi/pull/4209).
They are not shipped by agent-mods and are not claimed to be installed.
Existing native login/pool behavior described above does
not establish acceptance of those new enhancements.

The removed cache test exercised the native warm-cache request builder. That builder
did not independently mark tools or forward effort; reusable system/message
prefixes include earlier tool definitions. Normal generation options remain
owned by the native generation transport. No replacement provider, duplicate
secret store, login hook or cache wrapper is added.

See [removal scope](anthropic-native-provider-plan.md) and the local QA receipt
for verification of this target tree. No live credentials or billed requests
are used by these checks.

Reference: Anthropic prompt-caching documentation at
`https://platform.claude.com/docs/en/build-with-claude/prompt-caching`.
