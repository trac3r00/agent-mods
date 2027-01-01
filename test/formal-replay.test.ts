import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runReplay } from "../scripts/formal-replay.ts";
import { parseReplay, replayInputs, type Replay } from "../src/modules/intelligence/formal-replay.ts";
import { traceSteps } from "../src/modules/intelligence/formal-trace.ts";
import { posixPath, posixTest } from "./platform.ts";
import { useTempDir } from "./tmp.ts";

setDefaultTimeout(30_000);
const temp = useTempDir("formal-replay-", { real: true });
const traces = [{ model: "a.tla.ts", detail: "Error", steps: ["start", "settle(1)"] }];

test("a contract names a test and cannot carry a command, option or outside path", () => {
	const cargo = { runner: "cargo", manifest: "crates/a/Cargo.toml", target: "order", test: "replays" };
	expect(parseReplay("test/a.test.ts", "m")).toEqual({ runner: "bun", file: "test/a.test.ts" });
	expect(replayInputs(parseReplay(cargo, "m"))).toEqual(["crates/a/Cargo.toml"]);
	for (const bad of [
		{ ...cargo, command: "sh" }, { ...cargo, args: ["-x"] }, { ...cargo, env: {} }, { ...cargo, manifest: "../Cargo.toml" },
		{ ...cargo, target: "--config" }, { ...cargo, test: "a b" }, { ...cargo, test: undefined }, { runner: "sh", file: "x.sh" }, { runner: "constructor" },
		{ runner: "pytest", file: "-c.py", test: "t" }, { runner: "pytest", file: "t.py", test: "t;id" },
		{ runner: "go", module: "/tmp", package: ".", test: "TestA" }, { runner: "go", module: ".", package: ".", test: ".*" },
		{ runner: "ctest", build: "build", test: "-V" }, { runner: "swift", package: ".", test: "A.B/c|d" },
		{ runner: "apple", scheme: "App", project: "A.xcodeproj", workspace: "A.xcworkspace" }, { runner: "apple", scheme: "App", targets: ["watch"] },
		{ runner: "playwright", file: "a.sh", test: "t" }, "test/a.sh", ["a"], null,
	]) expect(() => parseReplay(bad, "m"), JSON.stringify(bad)).toThrow("unsupported replay");
});

test("steps keep arguments and task identity without source positions", () => {
	expect(traceSteps(`State 1: <Initial predicate>
State 2: <start() line 8, col 1 to line 9, col 57 of module ProgramCode>
State 3: <settle(1) line 8, col 1 to line 9, col 57 of module ProgramCode>
State 4: <Issue line 8, col 1 to line 9, col 5 of module M>
State 5: <advance() resumes [task 1]>`)).toEqual(["start", "settle(1)", "Issue", "advance resumes [task 1]"]);
});

const xctest = (tests: number, skipped = "") => `Test Suite 'All tests' passed\n\t Executed ${tests} test${tests === 1 ? "" : "s"}, with ${skipped}0 failures (0 unexpected) in 0.001 (0.002) seconds`;
const cases: Array<{ replay: Replay; tool: string; passes: string[]; empty: string[] }> = [
	{
		replay: { runner: "cargo", manifest: "Cargo.toml", target: "order", test: "replays" }, tool: "cargo",
		passes: ["test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 3 filtered out"],
		empty: ["test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 4 filtered out", "test result: ok. 0 passed; 0 failed; 1 ignored; 0 measured", ""],
	},
	{
		replay: { runner: "swift", package: ".", test: "T.S/testA" }, tool: "swift",
		passes: [xctest(1), `${xctest(0)}\n✔ Test run with 1 test in 0 suites passed after 0.001 seconds.`],
		empty: [`${xctest(0)}\n✔ Test run with 0 tests in 0 suites passed after 0.001 seconds.`, xctest(1, "1 test skipped and ")],
	},
	{ replay: { runner: "pytest", file: "t.py", test: "test_a" }, tool: "python3", passes: ["1 passed in 0.01s"], empty: ["1 skipped in 0.01s", "1 xfailed in 0.01s", "prints 1 passed\n1 skipped in 0.01s"] },
	{
		replay: { runner: "go", module: ".", package: ".", test: "TestA" }, tool: "go",
		passes: ['{"Action":"pass","Test":"TestA"}\n{"Action":"pass"}'],
		empty: ['{"Action":"output","Output":"testing: warning: no tests to run"}\n{"Action":"pass"}', '{"Action":"skip","Test":"TestA"}', '{"Action":"skip","Test":"TestA/b"}\n{"Action":"pass","Test":"TestA"}'],
	},
	{
		replay: { runner: "ctest", build: ".", test: "order" }, tool: "ctest",
		passes: ["100% tests passed, 0 tests failed out of 1"],
		empty: ["1/1 Test #1: order ...***Skipped 0.01 sec\n100% tests passed, 0 tests failed out of 1", "No tests were found!!!"],
	},
	{
		replay: { runner: "playwright", file: "a.spec.ts", test: "order" }, tool: "node_modules/.bin/playwright",
		passes: ['{"stats":{"expected":1,"skipped":0,"unexpected":0,"flaky":0}}'],
		empty: ['{"stats":{"expected":0,"skipped":1,"unexpected":0,"flaky":0}}', '{"stats":{"expected":0,"skipped":0,"unexpected":0,"flaky":1}}', "no report"],
	},
];

function workspace(tool: string) {
	const root = temp();
	for (const file of ["Cargo.toml", "t.py", "a.spec.ts"]) writeFileSync(join(root, file), "");
	const bin = tool.includes("/") ? root : join(root, "bin");
	const put = (name: string, body: string) => {
		mkdirSync(dirname(join(bin, name)), { recursive: true });
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
	};
	put("cmake", "exit 0");
	return { root, put, env: { PATH: posixPath(join(root, "bin")), HOME: root } };
}

for (const { replay, tool, passes, empty } of cases) {
	posixTest(`${replay.runner} replays pass only with proof that the named test ran`, async () => {
		const { root, put, env } = workspace(tool);
		const run = (body: string, options = {}) => {
			put(tool, body);
			return runReplay(replay, traces, { root, env, ...options });
		};
		const print = (text: string) => `cat <<'END'\n${text}\nEND`;
		for (const text of passes) expect((await run(print(text))).status, text).toBe("passed");
		for (const text of empty) expect((await run(print(text))).status, text).toBe("inconclusive");
		expect(await run(`${print(passes[0] ?? "")}\nexit 3`)).toMatchObject({ status: "failed", code: 3 });
		const seen = await run('printf "%s\\n%s" "$UNIFIED_TLA_TRACES" "$UNIFIED_TLA_STEPS"; exit 1');
		expect(seen.output).toBe(`${JSON.stringify(traces)}\na.tla.ts\tstart\na.tla.ts\tsettle(1)`);
		expect((await run("exec sleep 20", { timeoutMs: 200 })).status).toBe("timeout");
		expect((await run("exec sleep 20", { signal: AbortSignal.timeout(200) })).status).toBe("cancelled");
	});
}

posixTest("a missing tool is unsupported, and a failed build never tests an older binary", async () => {
	const { root, env } = workspace("ctest");
	expect(await runReplay({ runner: "playwright", file: "a.spec.ts", test: "x" }, [], { root, env })).toMatchObject({ status: "unsupported" });
	expect(await runReplay({ runner: "cargo", manifest: "Cargo.toml", target: "a", test: "b" }, [], { root, env })).toMatchObject({ status: "unsupported" });
	const build = workspace("ctest");
	build.put("cmake", "exit 2");
	build.put("ctest", "echo '100% tests passed, 0 tests failed out of 1'");
	expect(await runReplay({ runner: "ctest", build: ".", test: "order" }, [], { root: build.root, env: build.env })).toMatchObject({ status: "failed", detail: "cmake exit 2" });
});
