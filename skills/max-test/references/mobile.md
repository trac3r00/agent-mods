# Mobile apps: run a flow in a web preview

For React Native, Expo and SwiftUI apps only. A web site, server or CLI task never needs this file.

`mobile.mjs` builds the app with [OpenPeach](https://www.npmjs.com/package/@openpeach/cli), an optional tool you do not
install for the user (the package is `@openpeach/cli`; never install the bare `openpeach` package, an unrelated TUI
framework), serves the static preview on this computer and drives it in headless Chrome.
`<max-test>` below is the folder above this file's folder.

```sh
node <max-test>/scripts/mobile.mjs run <project> <flow.json> --out <new directory> [--device <preset>]
```

The flow is a JSON array, run in order until a step fails. An id is a `testID`, else the visible label.

```json
[
  { "tap": "add" },
  { "expect": { "id": "count", "label": "Items: 1" } },
  { "screenshot": "after-add" }
]
```

## Reading the result

| Exit | Meaning |
| --- | --- |
| 0 | Every step held. |
| 1 | A step failed: the reported bug reproduces, or a tap target is missing, ambiguous or off-screen. Read the step before calling it a bug. |
| 2 | Wrong usage, a non-empty `--out`, or not a mobile project (nothing ran). |
| 3 | Not run: OpenPeach or Chrome is missing. Say which, and how to install it. |
| 4 | The build or the browser failed. `evidence.json` keeps the end of the output. |

3 and 4 are never a pass. The tools are found through `OPENPEACH_BIN` or `openpeach` on PATH, and `AGENT_MODS_CHROME`
or an installed Chrome, Chromium or Edge. Without them, use the project's own tests and say the screen was not checked.

`<out>` holds `evidence.json` (each step with expected and observed, app and console errors), the screenshots
(`failure.png` on a failed step) and `preview/`, which `openpeach share preview --serve` shows again.
Uncaught app errors do not change the exit code, so read `appErrors`.

## In max-test

Write the flow from the report and run it before changing code: it should exit 1 for the reported reason. Fix, run the
same flow into a new directory until it exits 0, open the screenshots, and keep the flow as the regression.

## In max-qa

Write the user's journey as a flow with a screenshot at each point a person would judge, then open those screenshots:
a passing `expect` says nothing about layout. Return `preview/` and `evidence.json`. Inspecting does not fix.

## Limits (checked with OpenPeach 1.0.1)

- This is a web rendering, not a device. Native modules, gestures, permissions, the keyboard, performance and platform
  look need a simulator or a real device. That check is separate and this runner does not do it.
- Flows tap only. Typing does not reach the app, and nothing scrolls.
- Only React Native has been run. Expo and SwiftUI projects are detected but unverified.
- `openpeach describe`, `do` and `screenshot --target rn` do not work in 1.0.1; the runner does not use them.
