import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord } from "../../shared/data.ts";
import { slashPath } from "../../shared/paths.ts";
import { installation } from "./formal-tools.ts";
import { checkPython, pythonExpectation, type PythonExpectation } from "./formal-python.ts";
import { plainText, runFormalProcess } from "./formal-process.ts";
import { parseReplay, replayInputs, type Replay } from "./formal-replay.ts";
import { traceSteps } from "./formal-trace.ts";

export const MANIFEST = "formal/models.json";
/**
 * Native replays by model. Loaders released before typed replays reject anything but a Bun test path in the
 * manifest, so the manifest names a Bun test that starts the same native replay, and this file says which one.
 */
export const REPLAYS = "formal/replays.json";
export type Models = ReadonlyMap<string, readonly string[]>;

export function projectPath(value: unknown): value is string {
	return typeof value === "string" && /^[\w@.-]+(?:\/[\w@.-]+)*$/u.test(value)
		&& value.split("/").every((part) => part !== ".." && part !== ".");
}

export interface Contract {
	readonly engine: string;
	readonly python?: PythonExpectation;
	readonly property?: string;
	readonly combines: readonly string[];
	readonly replay?: Replay;
}

function nativeReplays(root: string, models: Readonly<Record<string, unknown>>): ReadonlyMap<string, Replay> {
	const file = join(root, REPLAYS);
	if (!existsSync(file)) return new Map();
	const value: unknown = JSON.parse(readFileSync(file, "utf8"));
	if (!isRecord(value)) throw new Error(`Expected native replays by model in ${REPLAYS}`);
	return new Map(Object.entries(value).map(([model, raw]) => {
		const entry = Object.hasOwn(models, model) ? models[model] : undefined;
		if (!isRecord(entry) || typeof entry.replay !== "string") throw new Error(`${REPLAYS}: ${model} needs a Bun test as its replay in ${MANIFEST}`);
		const replay = parseReplay(raw, model);
		if (replay.runner === "bun") throw new Error(`${REPLAYS}: ${model} must name a native runner`);
		return [model, replay];
	}));
}

export function loadPlan(root: string) {
	const value: unknown = JSON.parse(readFileSync(join(root, MANIFEST), "utf8"));
	if (!isRecord(value) || !Object.keys(value).length) throw new Error(`Expected model mappings in ${MANIFEST}`);
	const natives = nativeReplays(root, value);
	const models = new Map<string, readonly string[]>();
	const contracts = new Map<string, Contract>();
	const visiting = new Set<string>();
	const visit = (model: string): readonly string[] => {
		const known = models.get(model);
		if (known) return known;
		if (visiting.has(model)) throw new Error(`Cyclic composition: ${model}`);
		visiting.add(model);
		const adapter = adapterFor(model);
		const raw = value[model];
		const entry: unknown = Array.isArray(raw) ? { sources: raw } : raw;
		if (!isRecord(entry) || Object.keys(entry).some(key => !["sources", "property", "combines", "replay"].includes(key)
			&& !(key === "actions" && adapter.name === "tla-py"))) {
			throw new Error(`Invalid or missing contract: ${model}`);
		}
		const { sources, property, combines = [] } = entry;
		if (!Array.isArray(sources) || !sources.length || !sources.every(projectPath)
			|| (property !== undefined && (typeof property !== "string" || !/^[\w.-]+$/.test(property)))
			|| !Array.isArray(combines) || !combines.every(projectPath)
			|| (combines.length && (!property || new Set(combines).size < 2))) {
			throw new Error(`Invalid contract fields for ${model} in ${MANIFEST}`);
		}
		const mapped = entry.replay === undefined ? undefined : parseReplay(entry.replay, model);
		const native = natives.get(model);
		const replay = native ?? mapped;
		const inputs = new Set<string>([
			...sources, ...adapter.companions(model), ...(mapped ? replayInputs(mapped) : []), ...(native ? [REPLAYS, ...replayInputs(native)] : []),
		]);
		for (const part of combines) {
			inputs.add(part);
			for (const input of visit(part)) inputs.add(input);
		}
		const files = [...inputs];
		const python = adapter.name === "tla-py" ? pythonExpectation(property, entry.actions) : undefined;
		contracts.set(model, { engine: adapter.name, property, combines, replay, ...(python && { python }) });
		models.set(model, files);
		visiting.delete(model);
		return files;
	};
	for (const model of Object.keys(value)) visit(model);
	return { models, contracts };
}

/** Sources of the checker itself: a change here can affect every model. */
export function isRunnerSource(file: string): boolean {
	return /^(?:scripts\/(?:ci|formal[\w-]*)|src\/modules\/intelligence\/(?:formal[\w-]*|unified-tla))\.ts$/.test(file);
}

export function loadModels(root: string): Models {
	return loadPlan(root).models;
}

export function selectedModels(models: Models, changed?: readonly string[]): string[] {
	const edits = new Set(changed);
	if (!changed || edits.has(MANIFEST)) return [...models.keys()];
	return [...models].filter(([model, sources]) => edits.has(model) || sources.some((file) => edits.has(file))).map(([model]) => model);
}

export interface CheckOptions {
	readonly root: string;
	readonly python?: PythonExpectation;
	readonly beforeCoverage?: () => Promise<boolean>;
	readonly signal?: AbortSignal;
	readonly timeoutMs?: number;
	readonly binary?: string;
	readonly candidate?: string;
}

export type CheckResult = {
	readonly status: "bounded" | "conformant" | "violation" | "inconclusive";
	readonly detail: string;
	/** The actions of a counterexample in order, complete even when detail is shortened. */
	readonly steps?: readonly string[];
};

function verdict(code: number | string | undefined, output: string): CheckResult {
	const skipped = /^tla-ts (?:calls no |checks \d+ of the ).+$/m.exec(output);
	if (code === 0 && skipped) return { status: "inconclusive", detail: skipped[0].slice(0, 600) };
	const summary = /^\d+ states? generated, [1-9]\d* distinct states? found, 0 states? left on queue\.$/m.exec(output);
	if (code === 0 && summary && output.includes("Model checking completed. No error has been found.")) {
		return { status: "bounded", detail: summary[0] };
	}
	const trace = output.indexOf("Error:");
	if (typeof code === "number" && code >= 10 && code <= 14 && trace >= 0 && /^State 1:/m.test(output)) {
		return { status: "violation", detail: output.slice(trace, trace + 4000), steps: traceSteps(output.slice(trace)) };
	}
	return { status: "inconclusive", detail: `exit ${code ?? "unknown"}; ${output.slice(0, 600) || "no completion evidence"}` };
}

function unsearchedAwait(source: string): CheckResult | undefined {
	const code = source.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|(`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/.*$/gm, "$1");
	if (!/\bawait\b/.test(code)) return undefined;
	return {
		status: "inconclusive",
		detail: "the model uses await: TLA-ts runs an async function as one step, so a race across it was not searched. Export one function per part between awaits",
	};
}

const reactAdapter = `
import { basename, dirname } from "node:path";
const [, api, file, config] = process.argv;
const { checkerCommand, moduleIndex, moduleLibraries, tree } = await import(api);
const libraries = moduleLibraries(tree, moduleIndex(tree), file);
const { executable, args } = checkerCommand("./" + basename(file), "./" + basename(config), 1, libraries);
process.chdir(dirname(file));
process.execve(executable, [executable, ...args], process.env);
`;

function traceVerdict(code: number | string | undefined, output: string): CheckResult {
	let result: unknown;
	try {
		result = JSON.parse(output);
	} catch {
		return { status: "inconclusive", detail: `agent-tla returned no JSON verdict (exit ${code})` };
	}
	if (isRecord(result) && typeof result.at === "number" && Number.isSafeInteger(result.at) && result.at >= 0
		&& typeof result.rule === "string" && typeof result.detail === "string") {
		const detail = `${result.rule} at #${result.at}: ${result.detail}`.slice(0, 600);
		if (code === 0 && result.status === "conformant" && result.at > 0) return { status: "conformant", detail };
		if (code === 1 && result.status === "violation" && result.at > 0) return { status: "violation", detail };
		if (code === 2 && result.status === "inconclusive") return { status: "inconclusive", detail };
	}
	return { status: "inconclusive", detail: "agent-tla exit and evidence disagree" };
}

type Adapter = {
	readonly name: string;
	readonly suffix: string;
	readonly variable: string;
	companions(model: string): string[];
} & ({ readonly run: typeof checkPython } | {
	command(file: string, companions: string[], binary?: string, candidate?: string): { executable: string; args: string[]; nodePath?: string };
	parse: typeof verdict;
	gap?: typeof unsearchedAwait;
});

const adapters: readonly Adapter[] = [
	{
		name: "tla-py", suffix: ".tla.py", variable: "OMO_TLA_PY_BIN",
		companions: () => [], run: checkPython,
	},
	{
		name: "TLA-ts", suffix: ".tla.ts", variable: "OMO_TLA_BIN", companions: () => [],
		command(file, _, binary, candidate) {
			const install = installation("tla-ts", undefined, candidate);
			const args = ["-noGenerateSpecTE", file];
			if (!binary) args.unshift(install.entry);
			return { executable: binary ?? install.node, args, nodePath: binary || install.active ? undefined : join(install.dir, "..") };
		},
		parse: verdict, gap: unsearchedAwait,
	},
	{
		name: "react-tla", suffix: ".tla", variable: "OMO_REACT_TLA_NODE",
		companions: model => [model.slice(0, -4) + ".cfg"],
		command(file, companions, binary, candidate) {
			const install = installation("react-tla", undefined, candidate);
			const api = pathToFileURL(install.entry).href;
			return { executable: binary ?? install.node, args: ["--input-type=module", "-e", reactAdapter, api, file, ...companions] };
		},
		parse: verdict,
	},
	{
		name: "agent-tla", suffix: ".agent.json", variable: "OMO_AGENT_TLA_BIN",
		companions: () => [],
		command(file, _, binary) {
			return { executable: binary ?? join(homedir(), "Developer/agent-tla/bin/agent-tla"), args: ["check", file] };
		},
		parse: traceVerdict,
	},
];

function adapterFor(model: string): Adapter {
	const matches = adapters.filter(adapter => model.endsWith(adapter.suffix));
	if (!projectPath(model) || matches.length !== 1 || !matches[0]) throw new Error(`Expected one project-local unified-TLA adapter for ${model}`);
	return matches[0];
}

/** Run a trusted, finite model only. Never install, invoke a shell or execute a project-selected command. */
export async function checkModel(model: string, options: CheckOptions): Promise<CheckResult> {
	const { root, signal, timeoutMs = 30_000 } = options;
	const adapter = adapterFor(model);
	const file = resolve(root, model);
	const companions = adapter.companions(model);
	const local = (path: string) => projectPath(slashPath(relative(realpathSync(root), realpathSync(path))));
	for (const input of companions) {
		if (!existsSync(resolve(root, input))) return { status: "inconclusive", detail: `missing ${adapter.name} configuration: ${input}` };
	}
	const files = companions.map(input => resolve(root, input));
	if (!local(file) || !files.every(local)) {
		throw new Error("Model and configuration must be project-local files");
	}
	const { variable } = adapter;
	if ("run" in adapter) {
		const executable = process.env[variable];
		if (!executable || !isAbsolute(executable) || options.candidate) {
			return { status: "inconclusive", detail: `set ${variable} to an absolute trusted executable path` };
		}
		const deadline = performance.now() + timeoutMs;
		return adapter.run(file, options, async (args, env) => {
			const remaining = timeoutMs ? Math.ceil(deadline - performance.now()) : 0;
			if (signal?.aborted || (timeoutMs && remaining <= 0)) throw new Error("verification cancelled or timed out");
			return runFormalProcess({ executable, args, env: checkerEnv(env), cwd: root, signal, timeoutMs: remaining });
		});
	}
	const binary = options.candidate ? undefined : options.binary ?? process.env[variable];
	if (binary !== undefined && !isAbsolute(binary)) throw new Error(`${variable} must be an absolute executable path`);
	const { executable, args, nodePath } = adapter.command(file, files, binary, options.candidate);
	const env = nodePath ? { NODE_PATH: nodePath } : {};
	const result = await runFormalProcess({ executable, args, env: checkerEnv(env), cwd: root, signal, timeoutMs });
	if (result.code === "ENOENT") return { status: "inconclusive", detail: `checker missing; set ${variable} to an absolute executable path` };
	if (result.failure) return { status: "inconclusive", detail: result.failure === "cancelled" ? "cancelled" : `checker stopped: ${result.failure}` };
	const checked = adapter.parse(result.code, plainText(result));
	return (checked.status === "bounded" && adapter.gap?.(readFileSync(file, "utf8"))) || checked;
}

function checkerEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	return { PATH: process.env.PATH, HOME: homedir(), TMPDIR: process.env.TMPDIR, ...env };
}
