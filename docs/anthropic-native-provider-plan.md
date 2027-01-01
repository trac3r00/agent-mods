# Anthropic native provider removal scope

> Role: the scope record of one removal PR, kept as written. For setup and current
> behavior use [regular Anthropic API setup](anthropic-api-native.md); where the two
> differ, the source and that guide win.

Remove the separate managed `anthropic-api` mod while retaining the host's
native Anthropic API and Claude subscription providers. Existing user
credentials and configuration files are preserved, not migrated or deleted.

## Included behavior

- Remove managed module registration, implementation and obsolete tests.
- Remove the managed Setup editor and special bundle import/export handling.
- Remove the subscription-to-paid-API fallback and its usage configuration.
- Verify native multiple-account listing, pin precedence, eligible fallback
  and full native catalog exposure using isolated fixtures.
- Verify native API login, credential rotation and cache request contracts
  without a live provider request.
- Rebuild tracked distribution and run compiler, full Bun suite and shipped CLI.

## Differences in the current tree

Check these before relying on a line above:

- A subscription-to-paid-API switch exists in
  [`subscription-fallback.ts`](../src/modules/usage/subscription-fallback.ts), and its
  Anthropic lane names both `anthropic-api` and `anthropic`. Do not treat "paid fallback
  removed" as true today; see
  [billing and automatic switching](anthropic-api-native.md#billing-and-automatic-switching).
- The managed-provider tests, including the native API login and cache contract tests,
  are gone. [`test/anthropic-native-support.test.ts`](../test/anthropic-native-support.test.ts)
  is the remaining native-account check.
- [`scripts/preflight.ts`](../scripts/preflight.ts) still carries this PR's candidate map
  (base commit, engine version, test list and document fingerprints). It is not a gate
  for unrelated work until its owner reconciles it.

## Delivery boundary

This PR changes agent-mods only. Login menu, duplicate-key and account-naming
enhancements are pending in a companion upstream senpi PR; they are not code
shipped by agent-mods and are not claimed to be installed. The coordinator will
add that PR link separately and owns publication and the final gate review.

Unrelated Go/proxy routing, guard header hooks and project-sessions skill edits
are excluded. Installed host files, live auth and the source checkout are not
modified. No replacement provider, secret store or host monkeypatch is added.

## Evidence

The preparation receipt is retained at `.qa/anthropic-removal/receipt.md`
(local-ignore delivery evidence, not release documentation, so a fresh checkout does not
have it). It records the
exact host, commands, outcomes, changed paths and any baseline failures.
Historical managed-provider reports are marked historical and are not evidence
that native enhancements were delivered.
