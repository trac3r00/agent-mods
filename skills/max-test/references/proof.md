# Bounded proof: a rule checked on every input of a finite domain

Use it selectively, for a few critical rules whose whole input space is small and finite: permissions, state
transitions, money or release decisions. Large, unbounded, timing-dependent or I/O-bound behavior gets
[tests](tdd.md) or [fuzzing](../fdd/MODE.md) instead. [prove.mjs](../scripts/prove.mjs) stops at the first counterexample.
A successful check covers the full Cartesian product of the listed values. The rule must return exactly `true` for each.

## Order

1. From the requirement, not from the code, write the invariant, the finite domain and every assumption that makes
   that domain enough.
2. `node <skill-dir>/scripts/prove.mjs declare contract.json` writes `contract.json.lock`. Commit the contract, the
   invariant and the lock before the implementation exists, when the user allows commits.
3. Implement.
4. `node <skill-dir>/scripts/prove.mjs check contract.json [--timeout <seconds>]` (default 60).

`<skill-dir>` is the max-test folder.

The lock covers the claim, target, subject and invariant references, domain, assumptions, `maxCases` and the invariant
file's bytes. `declare` never replaces a lock. To change a rule, delete the lock and declare again, so the diff shows it,
and say why.

## Contract

`contract.json`:

```json
{
  "claim": "release exactly when tests passed and a reviewer or the owner approved",
  "target": "implementation",
  "subject": { "module": "release.mjs", "export": "release" },
  "invariant": { "module": "release.rule.mjs", "export": "holds" },
  "domain": [
    { "name": "passed", "values": [false, true] },
    { "name": "reviewed", "values": [false, true] },
    { "name": "owner", "values": [false, true] }
  ],
  "assumptions": ["the three facts are booleans and are read before the call"]
}
```

`release.rule.mjs`, declared first. It gets the arguments in domain order and the output:

```js
export const holds = ([passed, reviewed, owner], out) => out === (passed && (reviewed || owner));
```

`release.mjs`, written afterwards:

```js
export const release = (passed, reviewed, owner) => passed && (reviewed || owner);
```

`check` runs 8 of 8 cases. `passed && reviewed || owner` instead fails on `[false,false,true]`.

- Module paths resolve from the contract's folder. `maxCases` is optional (default 1000000); a larger product is rejected.
- The function gets a fresh copy of its inputs, may be async and must return JSON data. Use finite JavaScript numbers
  other than `-0`, plain objects with enumerable string-keyed data fields and dense arrays without extra fields.
  A lossy domain value invalidates the contract (exit 2). A return value that JSON would change or omit,
  including a `JSON.rawJSON()` wrapper, fails that case (exit 1).
- The invariant imports nothing, so it cannot borrow the implementation as its oracle. The words `import`, `require` and `getBuiltinModule`
  may not appear in its file, comments included. The subject and its dependencies must not import the invariant either.
- `target` is `model` when the subject is a hand-written model of a design, `implementation` when it is the code that
  ships. A passing model says nothing about any implementation.

## Result

- Exit 0: one JSON report with `status: "proved"`, the target, claim, cases executed of total, the sha256 of the
  contract, invariant and subject files, the assumptions and the scope.
- Exit 1: the first failing input, the reason and the output if available. A subject that throws returns no output.
  Add the case to the regression suite as a test that fails before the fix, then fix.
- Exit 2: nothing was checked to the end (no or stale lock, bad contract, missing module or export, process exit,
  timeout). This is "not proved".

Say "proved" only after a successful `check` run in this session, and quote its cases and scope. Passing tests, a clean
fuzz campaign, types and review are not proofs. Without the checker, the contract or the lock, say "not proved". There
is no stored receipt to trust later: the proof is running `check` again.

## Limits

- It runs trusted code in a worker thread. It is not a sandbox, and code written to cheat it can.
- Only the subject file is hashed, not what it imports.
- The invariant is hashed byte for byte: a checkout that rewrites its line endings makes the lock stale.
- Determinism is assumed: each input is called once.
- The lock detects a later change of the rule. Only git history shows that the rule was declared before the implementation.
- The claim is bounded to the listed values under the listed assumptions. It is not a universal proof.
