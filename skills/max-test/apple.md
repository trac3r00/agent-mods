# Apple test matrix

Run on a Mac with Node 24.2+ and Xcode 16+ selected. Without a Mac, report
Apple coverage as unavailable, not passed. From the project directory,
set `apple` to the runner in your checkout or installed **max-test** skill.
Use the project's shared scheme and existing dependencies, or a test URL
and an expected string from the journey. For a full Apple pass run both when
both are applicable. No separate simulator setup script is needed.

```sh
apple="$HOME/Developer/agent-mods/skills/max-test/scripts/apple.mjs"
# For an installed copy: apple="$HOME/.agents/skills/max-test/scripts/apple.mjs"
node "$apple" --scheme Store --workspace Store.xcworkspace
node "$apple" --url http://127.0.0.1:3000/cart --expect "Your cart"
```

Each command runs macOS natively, then iPhone and iPad serially. For a
mobile-only scheme append `--targets iphone,ipad`; for Mac only use
`--targets mac`. Do not drop a requested destination to make a failure green.
Use `--project Store.xcodeproj` instead of `--workspace` for a project,
or omit both for a Swift package. Use `xcodebuild -list` to find the scheme.
Only run trusted projects: build phases and tests execute project code.

The runner selects the newest available iOS runtime per family and creates
a new simulator for each check. It deletes only the device it created.
Device names and UUIDs go to stderr so a forced termination can be diagnosed.
If discovery fails, inspect `xcrun simctl list runtimes` and the selected
Xcode. It does not install components or change permissions.

* Native: `xcodebuild test` must succeed and the result bundle must show
  at least one passing test and no failures. Temporary results and build
  products are removed at the end.
* Web: for Mac Safari the owner must permit **Allow remote automation**
  in Safari Settings > Developer. Do not enable it on their behalf.
  iPhone and iPad sessions can run independently. SafariDriver starts a
  fresh session, loads the HTTP(S) URL, and checks rendered body text for
  up to ten seconds after navigation. Use non-sensitive test data and a
  distinctive success string. The result includes viewport dimensions and
  horizontal overflow. Overflow is a review signal, not an automatic failure.
  Check the actual interactions and layout separately.

Read each JSON result by `family` as it finishes. Any failed or unavailable destination
means a nonzero exit. A session creation error is not a website result.
If `cleanupError` appears, check the reported UUID in `xcrun simctl list devices`
for a remaining `max-test-` device. The runner still checks the next destination.
