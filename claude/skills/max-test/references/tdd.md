# Test first: red, green, refactor

Use it when the user asks for test-first or TDD work, or the behavior to build is clear enough to state before the code.

1. **Red.** Write one test of one behavior through the entry point a real caller uses, with expected values from the
   requirement. Run it and record the command and the failing output. It counts only when the assertion about the
   missing behavior fails. A compile, import or setup error is not red: add the smallest stub that lets the test run.
2. **Green.** Make the smallest change that passes it. Run that test, then the tests the change reaches.
3. **Refactor.** Improve names and structure while the tests stay green. No new behavior in this step.
4. Repeat with the next behavior.

Never weaken, skip or rewrite the test to get to green. If the test itself is wrong, say why, correct it and see it fail
again for the right reason. A test that passes before the change proves nothing about the change.

Report each behavior with its red command and failure, and its green command and result. Tests show the cases they ran;
they are not a proof ([proof.md](proof.md)).
