import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { explore, load } from "../../wave2/explore.ts";
import { type Fault, removeGuard } from "./fault.ts";

export interface Contract { readonly sources: readonly string[]; readonly model: string; readonly property: string }
export interface Case { readonly actions: readonly string[]; readonly expect?: string }
/** What the real product showed after a schedule, and the properties that its driver saw broken on the way. */
export interface Seen { readonly state: string; readonly broken: readonly string[] }
export interface Product {
	/** Real path of a source that the contract lists. */
	source(path: string): string;
	readonly scratch: string;
	run(command: readonly string[], options?: { cwd?: string; seconds?: number }): Promise<string>;
	/** Runs a native driver over all cases. It prints one `state<TAB>broken,properties` line for each. */
	drive(command: readonly string[], cases: readonly Case[]): Promise<Seen[]>;
	/** Like `drive`, for a driver that prints a line after every step. Schedules that begin another one share its run. */
	driveSteps(command: readonly string[], cases: readonly Case[]): Promise<Seen[]>;
	readonly driver: (file: string) => string;
}

/** The product could not be exercised here. Never a pass. */
export class UnsupportedProduct extends Error {}

export function readContract(dir: string): Contract {
	return JSON.parse(readFileSync(join(dir, "contract.json"), "utf8")) as Contract;
}

/**
 * Every transition of the model. A transition into a known state also gets a longer schedule: the model forgets how it
 * got there, but the product may not, and only later steps show that.
 */
function schedules(text: string, edges: ReturnType<typeof explore>["edges"]): string[][] {
	const machine = load(text);
	const now = () => JSON.stringify(machine.get());
	const known = new Set([now()]);
	return edges.flatMap(({ actions, state }, index) => {
		const key = JSON.stringify(state);
		if (!known.has(key)) {
			known.add(key);
			return [actions];
		}
		machine.set(state);
		const longer = [...actions];
		for (let turn = 0; turn < 2 * machine.actions.length; turn++) {
			const action = machine.actions[(index + turn) % machine.actions.length] ?? "";
			const before = now();
			machine.call[action]?.();
			if (now() !== before) longer.push(action);
		}
		return longer.length > actions.length ? [actions, longer] : [actions];
	});
}

/** The model's schedules, those that expose each weakened guard, then the counterexamples from the unified-TLA runner. */
export function casesFor(dir: string, observe: readonly string[], faults: readonly Fault[], traces = process.env.UNIFIED_TLA_TRACES): Case[] {
	const { model } = readContract(dir);
	const text = readFileSync(join(dir, "contract.tla.ts"), "utf8");
	const known = new Set(load(text).actions);
	const rows: unknown = JSON.parse(traces || "[]");
	if (!Array.isArray(rows)) throw new Error("UNIFIED_TLA_TRACES must be an array");
	const replays = rows.map((row: { model?: unknown; steps?: unknown } | null): Case => {
		if (row?.model !== model) throw new Error(`trace is for ${String(row?.model)}, not ${model}`);
		if (!Array.isArray(row.steps) || !row.steps.length) throw new Error("trace has no steps");
		for (const step of row.steps) if (!known.has(step)) throw new Error(`unknown step ${String(step)}`);
		return { actions: row.steps as string[] };
	});
	const { edges, violation } = explore(text);
	if (violation && !replays.length) throw new Error(`the model breaks ${violation.broken.join(", ")} by itself`);
	if (violation) return replays;
	const exposing = faults.map(({ name, model: guard }) => {
		const found = explore(removeGuard(text, guard)).violation;
		if (!found) throw new Error(`the model does not notice ${name}`);
		return found.actions;
	});
	const machine = load(text);
	const start = machine.get();
	const all = [...schedules(text, edges), ...exposing].map((actions): Case => {
		machine.set(start);
		for (const action of actions) machine.call[action]?.();
		const state = machine.get();
		return { actions, expect: observe.map(key => `${key}=${state[key]}`).join(",") };
	});
	return [...all, ...replays];
}

/** Runs only schedules that begin no other one, then reads each case off the run that contains it. */
export async function shareRuns(cases: readonly Case[], run: (schedules: readonly Case[]) => Promise<Seen[]>): Promise<Seen[]> {
	const keys = cases.map(({ actions }) => `${actions.join(",")},`);
	const order = keys.map((_, index) => index).sort((a, b) => (keys[a] ?? "") < (keys[b] ?? "") ? -1 : 1);
	const runs: { readonly at: number; readonly key: string; readonly actions: readonly string[] }[] = [];
	const place: { at: number; steps: number }[] = [];
	let total = 0;
	for (const index of order.reverse()) {
		const { actions } = cases[index] ?? { actions: [] };
		const last = runs.at(-1);
		if (!last?.key.startsWith(keys[index] ?? "")) {
			runs.push({ at: total, key: keys[index] ?? "", actions });
			total += actions.length;
		}
		place[index] = { at: runs.at(-1)?.at ?? 0, steps: actions.length };
	}
	const steps = await run(runs);
	if (steps.length !== total) throw new Error(`the product answered ${steps.length} of ${total} steps`);
	return place.map(({ at, steps: count }) => ({
		state: steps[at + count - 1]?.state ?? "", broken: [...new Set(steps.slice(at, at + count).flatMap(step => step.broken))],
	}));
}

export function judge(cases: readonly Case[], seen: readonly Seen[]): void {
	if (!cases.length || seen.length !== cases.length) throw new Error(`the product answered ${seen.length} of ${cases.length} schedules`);
	const say = (index: number) => cases[index]?.actions.join(" > ");
	const broken = seen.findIndex(row => row.broken.length);
	if (broken >= 0) throw new Error(`${seen[broken]?.broken.join(", ")} is broken after ${say(broken)}: ${seen[broken]?.state}`);
	const other = cases.findIndex(({ expect }, index) => expect !== undefined && expect !== seen[index]?.state);
	if (other >= 0) throw new Error(`the product differs from the model after ${say(other)}: expected ${cases[other]?.expect}, saw ${seen[other]?.state}`);
}

function open(dir: string, root: string, scratch: string, children: Set<Bun.Subprocess>): Product {
	const { sources } = readContract(dir);
	const real = realpathSync(root);
	const found = new Map(sources.map(path => {
		let file: string;
		try {
			file = realpathSync(join(real, path));
		} catch {
			throw new UnsupportedProduct(`missing product source ${path}`);
		}
		if (relative(real, file).startsWith("..") || !statSync(file).isFile()) throw new UnsupportedProduct(`${path} is not a file of the product`);
		return [path, file] as const;
	}));
	const run: Product["run"] = async ([command = "", ...args], { cwd = scratch, seconds = 120 } = {}) => {
		const PATH = `${process.env.PATH ?? ""}:${join(homedir(), ".cargo/bin")}`;
		const program = Bun.which(command, { PATH });
		if (!program) throw new UnsupportedProduct(`${command} is not installed`);
		const child = Bun.spawn(["/usr/bin/nice", "-n", "15", program, ...args], {
			cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: seconds * 1000, killSignal: "SIGKILL",
			env: { PATH, HOME: homedir(), TMPDIR: scratch, CARGO_TARGET_DIR: join(scratch, "target"), CARGO_NET_OFFLINE: "true" },
		});
		children.add(child);
		const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
		children.delete(child);
		if (code !== 0) throw new Error(`${basename(command)} ended with ${child.signalCode ?? code} after ${out.split("\n").length - 1} answers: ${err.trim().slice(-1500)}`);
		return out;
	};
	const product: Product = {
		scratch, run,
		source(path) {
			const file = found.get(path);
			if (!file) throw new Error(`${path} is not in contract.json`);
			return file;
		},
		driver: file => join(dir, file),
		async drive(command, cases) {
			const file = join(scratch, "schedules.txt");
			await Bun.write(file, cases.map(({ actions }) => `${actions.join(",")}\n`).join(""));
			return (await run([...command, file])).trimEnd().split("\n").map(line => {
				const [state = "", broken = ""] = line.split("\t");
				return { state, broken: broken.split(",").filter(Boolean) };
			});
		},
		driveSteps: (command, cases) => shareRuns(cases, schedules => product.drive(command, schedules)),
	};
	return product;
}

/** Entry point of a `probe.ts`: one absolute product root, a JSON verdict on the last line, no leftovers. */
export async function probeProduct(dir: string, observe: readonly string[], faults: readonly Fault[], evidence: string, check: (product: Product, cases: readonly Case[]) => Promise<Seen[]>): Promise<void> {
	const children = new Set<Bun.Subprocess>();
	let scratch: string | undefined;
	const clean = () => { if (scratch) rmSync(scratch, { recursive: true, force: true }); };
	for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
		process.on(signal, () => {
			for (const child of children) child.kill("SIGKILL");
			clean();
			process.exit(code);
		});
	}
	try {
		const [root, ...rest] = process.argv.slice(2);
		if (!root || rest.length || !isAbsolute(root)) throw new Error("usage: bun probe.ts /absolute/product/root");
		const cases = casesFor(dir, observe, faults);
		scratch = mkdtempSync(join(tmpdir(), `tla-${basename(dir)}-`));
		judge(cases, await check(open(dir, root, scratch, children), cases));
		const replayed = cases.filter(({ expect }) => expect === undefined).length;
		console.log(JSON.stringify({ status: "passed", checks: cases.length, evidence: `${evidence}; ${replayed} counterexamples replayed` }));
	} catch (error) {
		const unsupported = error instanceof UnsupportedProduct;
		console.log(JSON.stringify({ status: unsupported ? "unsupported" : "failed", reason: error instanceof Error ? error.message : String(error) }));
		process.exitCode = unsupported ? 2 : 1;
	} finally {
		clean();
	}
}
