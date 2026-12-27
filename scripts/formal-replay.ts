import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { projectPath } from "../src/modules/intelligence/formal.ts";
import { plainText, runFormalProcess, type Execution } from "../src/modules/intelligence/formal-process.ts";
import { replayPaths, type Replay } from "../src/modules/intelligence/formal-replay.ts";
import { slashPath } from "../src/shared/paths.ts";
import { BUN_TEST, nodeBinary } from "./suites.ts";

export interface Trace {
	readonly model: string;
	readonly detail: string;
	readonly steps: readonly string[];
}

export interface ReplayResult {
	readonly status: "passed" | "failed" | "unsupported" | "timeout" | "cancelled" | "inconclusive";
	readonly detail: string;
	readonly code?: Execution["code"];
	readonly output?: string;
}

export interface ReplayOptions {
	readonly root: string;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
	readonly env?: NodeJS.ProcessEnv;
}

interface Command {
	readonly tool: string;
	/** An absolute program chosen by this file. Otherwise tool is looked up on PATH. */
	readonly executable?: string;
	readonly args: readonly string[];
	readonly cwd?: string;
	readonly env?: NodeJS.ProcessEnv;
	readonly inherit?: boolean;
	readonly graceMs?: number;
	readonly timeoutMs?: number;
	/** make compares whole seconds on some systems, so a source edited in the second of its build would keep the old binary: wait that second out. */
	readonly rebuildsBySecond?: boolean;
}

interface Counts { readonly passed: number; readonly skipped: number }

interface Plan {
	/** Earlier commands build what the last one tests. */
	readonly commands: readonly Command[];
	/** What the tool itself says it ran. Undefined for Bun, whose exit code already rejects an empty run. */
	readonly evidence?: (run: Execution) => Counts;
	readonly unsupported?: RegExp;
}

const MINUTE = 60_000;
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const sum = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].reduce((total, [, n]) => total + Number(n), 0);

function jsonLines(text: string): Array<Record<string, unknown>> {
	return text.split("\n").flatMap((line) => {
		if (!line.startsWith("{")) return [];
		try {
			return [JSON.parse(line) as Record<string, unknown>];
		} catch {
			return [];
		}
	});
}

function plan(replay: Replay, root: string): Plan | string {
	switch (replay.runner) {
		case "bun":
			return { commands: [{ tool: "bun", executable: process.execPath, args: [...BUN_TEST, `./${replay.file}`], inherit: true }] };
		case "cargo":
			return {
				commands: [{ tool: "cargo", args: ["test", "--manifest-path", replay.manifest, "--locked", "--offline", "--test", replay.target, "--", "--exact", replay.test] }],
				evidence: ({ stdout }) => ({ passed: sum(stdout, /^test result: ok\. (\d+) passed/gm), skipped: sum(stdout, /^test result: .*?(\d+) ignored/gm) }),
			};
		case "swift":
			return {
				commands: [{ tool: "swift", args: ["test", "--package-path", replay.package, "--disable-automatic-resolution", "--filter", `^${literal(replay.test)}(\\(\\))?$`] }],
				evidence: (run) => {
					const text = plainText(run);
					const xctestTotal = [...text.matchAll(/^\s*Executed (\d+) tests?, with (?:(\d+) tests? skipped and )?/gm)].at(-1);
					const skipped = Number(xctestTotal?.[2] ?? 0) + [...text.matchAll(/ Test .+ skipped/g)].length;
					return { passed: Number(xctestTotal?.[1] ?? 0) - Number(xctestTotal?.[2] ?? 0) + sum(text, /Test run with (\d+) tests? .*passed/g), skipped };
				},
			};
		case "apple": {
			if (process.platform !== "darwin") return "Apple tests need macOS with Xcode"; // slop-ok: Xcode exists only on macOS
			const targets = replay.targets ?? ["mac", "iphone", "ipad"];
			const container = replay.project ? ["--project", replay.project] : replay.workspace ? ["--workspace", replay.workspace] : [];
			return {
				commands: [{
					tool: "node", executable: Bun.which(nodeBinary()) ?? undefined,
					args: [join(import.meta.dir, "../skills/max-test/scripts/apple.mjs"), "--scheme", replay.scheme, ...container, "--targets", targets.join(",")],
					graceMs: 30_000, timeoutMs: targets.length * 25 * MINUTE,
				}],
				evidence: ({ stdout }) => {
					const rows = jsonLines(stdout).map(({ ok, evidence }) => ok === true ? evidence as { passed: number; skipped?: number } : { passed: 0 });
					return rows.length === targets.length && rows.every((row) => row.passed > 0)
						? { passed: rows.reduce((n, row) => n + row.passed, 0), skipped: rows.reduce((n, row) => n + (row.skipped ?? 0), 0) } : { passed: 0, skipped: 0 };
				},
			};
		}
		case "pytest":
			return {
				commands: [{ tool: "python3", args: ["-m", "pytest", "-q", "--color=no", "-p", "no:cacheprovider", `./${replay.file}::${replay.test}`], env: { PYTHONDONTWRITEBYTECODE: "1" } }],
				evidence: ({ stdout }) => {
					const last = stdout.trimEnd().split("\n").at(-1) ?? "";
					return { passed: sum(last, /(\d+) passed/g), skipped: sum(last, /(\d+) (?:skipped|xfailed|xpassed)/g) };
				},
				unsupported: /No module named pytest/,
			};
		case "go":
			return {
				commands: [{
					tool: "go", cwd: join(root, replay.module), env: { GOPROXY: "off", GOTOOLCHAIN: "local" },
					args: ["test", "-count=1", "-json", "-run", `^${literal(replay.test)}$`, replay.package === "." ? "." : `./${replay.package}`],
				}],
				evidence: ({ stdout }) => {
					const events = jsonLines(stdout);
					return {
						passed: events.filter(({ Test, Action }) => Test === replay.test && Action === "pass").length,
						skipped: events.filter(({ Test, Action }) => typeof Test === "string" && Action === "skip").length,
					};
				},
			};
		case "ctest": {
			const settings = join(root, replay.build, "CMakeCache.txt");
			const rebuildsBySecond = existsSync(settings) && /^CMAKE_GENERATOR:.*Makefiles/m.test(readFileSync(settings, "utf8"));
			return {
				commands: [
					{ tool: "cmake", args: ["--build", replay.build, "--parallel", "1"], rebuildsBySecond },
					{ tool: "ctest", args: ["--test-dir", replay.build, "--no-tests=error", "--output-on-failure", "-R", `^${literal(replay.test)}$`] },
				],
				evidence: ({ stdout }) => ({
					passed: sum(stdout, /^100% tests passed.* out of (\d+)$/gm),
					skipped: [...stdout.matchAll(/\*\*\*(?:Skipped|Not Run)|\((?:Skipped|Disabled|Not Run)\)/g)].length,
				}),
			};
		}
		case "playwright": {
			const tool = Bun.which("playwright", { PATH: join(root, "node_modules/.bin") });
			if (!tool) return "Playwright is not installed in this project";
			return {
				commands: [{ tool: "playwright", executable: tool, args: ["test", replay.file, "--workers=1", "--retries=0", "--reporter=json", "--grep", `(^| )${literal(replay.test)}$`] }],
				evidence: ({ stdout }) => {
					const { stats } = JSON.parse(stdout) as { stats: { expected: number; skipped: number; flaky: number; unexpected: number } };
					return { passed: stats.unexpected || stats.flaky ? 0 : stats.expected, skipped: stats.skipped };
				},
				unsupported: /Executable doesn't exist at/,
			};
		}
	}
}

/** Trusted checkouts only: a replay executes project code. */
export async function runReplay(replay: Replay, traces: readonly Trace[], options: ReplayOptions): Promise<ReplayResult> {
	const { root, signal, env = process.env } = options;
	const base = realpathSync(root);
	for (const path of replayPaths(replay)) {
		const local = slashPath(relative(base, realpathSync(join(root, path))));
		if (local !== "" && !projectPath(local)) throw new Error(`Expected a project-local replay path: ${path}`);
	}
	const selected = plan(replay, root);
	if (typeof selected === "string") return { status: "unsupported", detail: selected };
	const data = {
		UNIFIED_TLA_TRACES: JSON.stringify(traces),
		UNIFIED_TLA_STEPS: traces.flatMap(({ model, steps }) => steps.map((step) => `${model}\t${step}`)).join("\n"),
	};
	let run: Execution | undefined;
	for (const command of selected.commands) {
		const executable = command.executable ?? Bun.which(command.tool, { PATH: env.PATH ?? "" })
			?? (command.tool === "cargo" ? Bun.which("cargo", { PATH: join(env.CARGO_HOME ?? join(env.HOME ?? homedir(), ".cargo"), "bin") }) : null);
		if (!executable) return { status: "unsupported", detail: `${command.tool} is not installed` };
		run = await runFormalProcess({
			executable, args: command.args, cwd: command.cwd ?? root, signal, maxOutput: 8 * 1024 * 1024,
			timeoutMs: options.timeoutMs ?? command.timeoutMs ?? 10 * MINUTE, inherit: command.inherit, graceMs: command.graceMs,
			env: {
				...env, ...data, ...command.env,
				...(replay.runner === "apple" && Object.fromEntries(Object.entries(data).map(([key, value]) => [`TEST_RUNNER_${key}`, value]))),
			},
		});
		const output = plainText(run).slice(-4000);
		const { code } = run;
		if (run.failure === "cancelled") return { status: "cancelled", detail: `${command.tool} was stopped`, code };
		if (run.failure === "timeout") return { status: "timeout", detail: `${command.tool} exceeded its time limit`, code, output };
		if (run.failure) return { status: "inconclusive", detail: `${command.tool}: ${run.failure}`, code, output };
		if (selected.unsupported?.test(plainText(run))) return { status: "unsupported", detail: `${command.tool} is missing a required component`, code, output };
		if (code !== 0) return { status: "failed", detail: `${command.tool} exit ${code}`, code, output };
		if (command.rebuildsBySecond) await Bun.sleep(1000 - Date.now() % 1000);
	}
	if (!run) throw new Error("A replay needs a command");
	if (!selected.evidence) return { status: "passed", detail: "exit 0", code: 0 };
	let counts: Counts;
	try {
		counts = selected.evidence(run);
	} catch {
		counts = { passed: 0, skipped: 0 };
	}
	const { passed, skipped } = counts;
	if (passed > 0 && !skipped) return { status: "passed", detail: `${passed} test${passed === 1 ? "" : "s"}`, code: 0 };
	return { status: "inconclusive", detail: `exit 0 without proof that the test ran: ${passed} passed, ${skipped} skipped`, code: 0, output: plainText(run).slice(-4000) };
}
