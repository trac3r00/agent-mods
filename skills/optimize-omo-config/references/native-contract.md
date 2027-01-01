# Native OmO configuration contract

This reference records the local contract observed on 2026-09-27, the route
resolution observed in the 5.1.203 runtime on 2026-12-31, and the boundaries the
planner enforces. Recheck it against the installed host before
creating each new snapshot; host versions can change the schema.

## Observed paths and shapes

- The September host ran `omo-ai` 5.0.0 with `@code-yeongyu/senpi` 2026.9.26.
  The December host runs OmO 5.1.203 with senpi 2026.12.29-3.
- The model-choice stage writes `~/.omo/omo.jsonc`, falling back to an existing
  `~/.omo/omo.json`. It writes native-harness settings under `[native]`; if the
  existing file has `[senpi]` and no `[native]`, it preserves `[senpi]` as the
  native block rather than creating a competing block.
- Category and agent assignments are named records under `categories.<name>` and
  `agents.<name>`, at the root or in the native block. Both record names
  are schema-driven, not a closed enum. Built-in category examples in the
  installed runtime use `model: "provider/model-id"` and `variant`.
- The parent independently confirmed the installed runtime schema accepts
  `model` strings and `models` fallback arrays containing strings or objects;
  category entries also retain the legacy `fallback_models` field and support
  other target-specific fields. The complete agent/category field schema is not
  exported from the installed `categoryCoverage` runtime module.
- Runtime category availability is derived from `registry.getAvailable()` and
  category fallback chains. A catalog listing is not access evidence.
- `omo auth check --provider <provider> --model <model> --json --no-refresh`
  can provide an access snapshot. A provider-level `ready` status alone does
  not prove model entitlement or sufficient paid API balance. The command's
  default refresh behavior is deliberately not used here.

## Observed route resolution (5.1.203)

- Files merge first: the user file, then project files from farthest to nearest.
  The merged root is then overlaid by the merged harness block, then by the active
  `profiles.<name>` and that profile's harness block. A user file's `[native]`
  therefore outranks a project file's root. Records merge by key; arrays replace.
- Within one file `[senpi]` is ignored when `[native]` is present, so adding a
  `[native]` block to a `[senpi]` file would drop its settings.
- A `models` entry may name a key of the root or block `models` catalog, which
  supplies the model and its `reasoning`. Only one hop is followed. Compare
  `reasoning`, `reasoningEffort`, then `variant`, trimming and lowercasing.
  `none` means `off`, as does `thinking: {type: "disabled"}` if no effort was
  supplied. Preserve the original spelling on a no-op. Additional model
  settings such as provider options require review.
- `modelChains({cwd, env, models})` returns each category and agent with its
  status, `runtime` chain and rungs. Rungs from configuration have the source
  `omo.json`. It does not expose effort or the owning file, so the planner derives
  both from the config and checks only names and ordered models against the host.
- `configDoctorFindings({cwd, env})` returns the native parse and validation
  findings for the same files.
- Renamed categories (for example `git`, now `quick`) are reported under the new
  name.

## Planner boundary

Snapshot v1 requires a versioned `nativeContract` with the `block` for unowned
assignments, the `models` output field, both known legacy selection fields, and a
complete target inventory copied from the installed host contract. The planner
does not hardcode a role/category enum and does not claim to validate the host's
full strict schema.

`nativeContract.effective` is optional for replay of legacy snapshots. Without
it, unowned root targets require review. Legacy block-only snapshots may still
propose new targets. Always supply the report for a draft meant to be applied.
The target list must equal the host's, the normalized draft hash must match
`existingConfig`, and the host must have reported no validation findings.
Resolve the full proposed config again after planning.

A target with one of these reasons is `needs-review` and stays unchanged:

| Reason | Cause |
| --- | --- |
| `disabled-target` | Disabled in any scope, or by the host |
| `legacy-selection-fields-present` | `model` or `fallback_models` in any scope; precedence can differ by host version |
| `per-model-settings-require-review` | A `models` object with more than `model` and `reasoning` |
| `target-overrides-require-review` | A field in any scope that may depend on the model |
| `profile-overlay-requires-review` | The active profile (any profile without a host report) sets the target or the model catalog |
| `unresolved-model-reference` | Unknown alias, alias of an alias, or effort inside the model string (`provider/model:high`) |
| `duplicate-incumbent` | One model twice in a chain; evidence is per model |
| `host-route-mismatch` | The host's configured or running chain differs from the one the planner derived |
| `inherited-route` | The host supplies the chain; nothing in configuration owns it |
| `owned-by-another-file` | A file other than the draft decides the chain |
| `ambiguous-ownership` | Several scopes set the chain and there is no host report |
| `effort-unverified` | The chain sets effort but a selected model's evaluation doesn't state one |

All other fields and unlisted custom targets are copied unchanged into the
proposal.

Both helpers accept normalized JSON, not JSONC, and only print. `routes.mjs`
loads the resolver named on its command line and gives it a temporary home. The
planner does not read `auth.json`, `models.json`, or live configuration; it does not
refresh credentials, contact a provider, write a config file, or apply a plan.

## Provenance

Locally inspected files:

- `omo-ai/bin/lib/setup-model-choices-import.js`
- `omo-ai/plugin/runtime/category-coverage/index.js` (5.1.203 for route resolution)
- `@code-yeongyu/senpi/dist/core/model-config-schema.d.ts`
- `omo-ai/package.json` and `@code-yeongyu/senpi/package.json`

Official upstream schema sources at commit
`4139d615e140f267de4a34e57499fa7a5b8c7e7d` (retrieved by the investigation
agent; not assumed to be byte-identical to the installed version):

- [Category schema](https://github.com/code-yeongyu/oh-my-openagent/blob/4139d615e140f267de4a34e57499fa7a5b8c7e7d/packages/omo-config-core/src/schema/category.ts)
- [Agent schema](https://github.com/code-yeongyu/oh-my-openagent/blob/4139d615e140f267de4a34e57499fa7a5b8c7e7d/packages/omo-config-core/src/schema/agent.ts)
- [OmO config reference](https://github.com/code-yeongyu/oh-my-openagent/blob/4139d615e140f267de4a34e57499fa7a5b8c7e7d/docs/reference/omo-json.md)

Recheck route resolution against an installed host with
`OMO_RESOLVER=/path/to/category-coverage/index.js node --test test/routes.test.mjs`.
Without `OMO_RESOLVER` those cases are skipped.

When the current installed contract cannot be confirmed, set no candidates or
mark the inventory incomplete. Never fill the gap with a guessed model ID,
field, role, category, benchmark result, or access status.
