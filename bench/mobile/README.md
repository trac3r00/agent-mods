# Mobile flow example

`cart/` is a React Native counter with a bug: **Remove** takes the count below zero. `flow.json` adds one item, removes
two and expects `Items: 0`. The runner and its rules are in
[`skills/max-test/references/mobile.md`](../../skills/max-test/references/mobile.md).

Run from the repository root with OpenPeach and Chrome installed. The fix goes into a copy, so the example keeps its bug.

```sh
M=skills/max-test/scripts/mobile.mjs; T=$(mktemp -d); cp -r bench/mobile/cart "$T/cart"
node $M run "$T/cart" bench/mobile/flow.json --out "$T/before"                        # exit 1: Items: -1
sed -i.bak 's/setItems(items - 1)/setItems(Math.max(0, items - 1))/' "$T/cart/App.tsx"
node $M run "$T/cart" bench/mobile/flow.json --out "$T/after"                         # exit 0
```

## Results (2026-12-31, Linux, OpenPeach 1.0.1, headless Chromium)

| Input | Exit | What happened |
| --- | --- | --- |
| `cart/` as committed | 1 | `count` expected `Items: 0`, observed `Items: -1` ([screenshot](evidence/before/failure.png)) |
| the same app with the fix | 0 | every step held ([screenshot](evidence/after/end.png)) |
| a `package.json` with only `react` and `react-dom` | 2 | not a mobile project; the tool stand-ins were never started and `--out` was not created |
| no OpenPeach on PATH and no `OPENPEACH_BIN` | 3 | `not run`, with the install hint; `--out` was not created |

`evidence/` holds the screenshots and `evidence.json` of the first two. The built `preview/` folders are not committed,
so the `preview` entry in those files points at what a run writes. This is a web preview; no simulator or device ran.

## Shared reference against instructions in each skill

Two ways to give `max-test` and `max-qa` the same procedure, built in a temporary folder:

- **A**: the reference text inline in both `SKILL.md` files, and a copy of `mobile.mjs` in each skill.
- **B** (shipped): one reference and one script in `max-test`; one conditional line in each `SKILL.md`.

Instructions loaded per input (`SKILL.md`, plus the mobile reference in B). Mode files are the same in both and left out.

| Input | A bytes / lines | B bytes / lines |
| --- | --- | --- |
| mobile bug (`max-test`) | 6667 / 129 | 6765 / 129 |
| mobile journey (`max-qa`) | 6180 / 114 | 6277 / 114 |
| web task (`max-test`) | 6667 / 129 | 3990 / 73 |

Duplicated in A: 2764 bytes of procedure and the whole script (20452 bytes, 420 lines). In B: only the one line each
skill carries (under 90 bytes). A third layout, a copy of the reference in each skill behind the same conditional line,
would load what B loads and still duplicate the reference and the script; it was not run.

### One agent run per cell

`omo --print` 5.1.195 with `--no-extensions --no-skills --no-context-files`, `--skill` for the variant's two skills only,
on a fresh copy of each project, `timeout 420`. **One run per cell is an observation, not statistical evidence**, and the
runs shared one computer.

| Variant, input | Skill files read after `SKILL.md` | `mobile.mjs` run | Exit codes | Seconds |
| --- | --- | --- | --- | --- |
| A, mobile bug | `dogfood/MODE.md`, the script's source | yes, own copy | 1 before the fix, 0 after | 102 |
| B, mobile bug | `dogfood/MODE.md`, `mobile.md` | yes, shared | 1 before the fix, 0 after | 86 |
| A, mobile journey | `dft/MODE.md` | yes, own copy | 0 journey, 1 remove on empty cart | 33 |
| B, mobile journey | `dft/MODE.md`, `mobile.md` | yes, shared | 0 journey, 1 remove on empty cart | 35 |
| A, web task | `dogfood/MODE.md` | no | no runner call; `node --test` failed before the fix, passed after | 27 |
| B, web task | none | no, and `mobile.md` not read | no runner call; `node --test` failed before the fix, passed after | 17 |

All six runs ended with `omo` exit 0. In both variants the mobile runs found the bug and the web runs stayed off the
runner. The difference that does not depend on the model is what gets loaded and what has to be kept in step.
A's journey cell is a rerun: the first copy of its text still named `max-test`'s folder, so that run used the wrong copy.
