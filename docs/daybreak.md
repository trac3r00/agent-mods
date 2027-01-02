# Daybreak

The `daybreak` module is enabled in full and lite profiles. It adds
`gpt-daybreak-blue-latest` and `gpt-daybreak-red-latest` to the `openai` and
`chatgpt-subscription` catalogs when missing. Existing model definitions,
credentials, account rotation, and native transports are preserved. Reload
with `/mods reload` after installing the change.

Select the alias under the provider for your approved access path: OpenAI API
uses an API project key; ChatGPT Subscription uses the signed-in Codex account.
The module sends `access_programs.cyber` as `daybreak_blue` or `daybreak_red`
for the corresponding alias. Ordinary models are left unchanged. It does not
probe entitlements or send background inference requests.

Catalog visibility means the client supports the model, not that the account
has approval. OpenAI checks both model and program access on the request.
Blue approval does not imply Red approval. Use the approved organization,
workspace, and API project, with access enabled by its administrator.
An access rejection is returned by the native transport, not retried as
standard safeguards by this module.

On older hosts, subscription aliases use a conservative 272,000-token input
budget and 128,000-token output limit rather than assuming API context limits.
Shipped or user-configured metadata takes precedence.

Added API entries use a 922,000-token context window for Blue and 272,000 for Red;
both lanes use 128,000 maximum output tokens. The module's listed prices are a snapshot
dated 2026-10-19 in [`runtime.ts`](../src/modules/daybreak/runtime.ts); check the model
cards before budgeting.

## Check and troubleshoot

| Symptom | What it means and what to do |
| --- | --- |
| Alias missing | Check `/mods health` and that `daybreak` is on (`/mods modules list`), then `/mods reload` or start a fresh process. An active [model blacklist](model-blacklist.md) rule also hides it. |
| Load error `could not find the OmO engine` or `native OpenAI providers` | The host layout has no native providers the module can find. Fix the OmO installation; do not copy credentials or add a proxy provider. |
| Standalone OmO reports no native provider | That binary does not serve `openai` or `chatgpt-subscription`; use a build that does. |
| Alias listed, request rejected | Entitlement is missing for that organization, project or workspace. Ask its administrator. Switching to an ordinary model is your decision, not an automatic retry. |

Do not send a live request just to test access unless the user asked for it.

Source: [`index.ts`](../src/modules/daybreak/index.ts) registers the providers and
[`runtime.ts`](../src/modules/daybreak/runtime.ts) adds entries and the access program.
After changing them, run the standalone registration and module toggle checks:

```sh
bun test test/standalone.test.ts test/core-shared.test.ts
```

These do not assert the `access_programs.cyber` payload or the added model metadata
(the dedicated `test/daybreak.test.ts` was removed in commit `72f0ee5`), and no offline
test can prove approval. A change to the payload needs its own focused check.

## Missing entries on another machine

The upstream subscription catalog can omit Daybreak even when the OpenAI API
catalog includes it. A manual entry in one machine's `~/.omo/agent/models.json`
does not propagate to another machine. This module removes that dependency;
it does not copy credentials or grant provider approval.

References, checked October 19, 2026:

- [Daybreak overview](https://help.openai.com/en/articles/20001258-trusted-access-for-cyber)
- [Responses API access programs](https://developers.openai.com/api/docs/guides/daybreak)
- [Blue model](https://developers.openai.com/api/docs/models/gpt-daybreak-blue-latest)
- [Red model](https://developers.openai.com/api/docs/models/gpt-daybreak-red-latest)
