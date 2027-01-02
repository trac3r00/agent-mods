import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { tracesFor } from "../../wave1/replay.ts";

export type State = Record<string, string | number | boolean>;
export interface Product {
	readonly actions: Readonly<Record<string, () => unknown>>;
	/** What the product did, under the names of the model's exported variables. */
	state(): State;
	close?(): unknown;
}
export interface Contract {
	readonly dir: string;
	readonly load: (root: string, work: string) => Promise<() => Product | Promise<Product>>;
	/** The properties, judged on the product's own state and never on the model's. */
	readonly holds: Readonly<Record<string, (state: State) => boolean>>;
	/** The actions the model shares, when the product offers more. */
	readonly only?: readonly string[];
	readonly schedules: readonly (readonly string[])[];
	readonly walks: number;
	readonly evidence: (open: () => Promise<Product>) => Promise<string>;
}

export class Unsupported extends Error {}

/** Runs one compiler step at low priority. */
export async function command(argv: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<void> {
	const child = Bun.spawn(["nice", "-n", "15", ...argv], { env: { ...process.env, ...env }, stdin: "ignore", stdout: "ignore", stderr: "pipe", timeout: 60_000 });
	const errors = await new Response(child.stderr).text();
	if (await child.exited !== 0) throw new Error(`${argv[0]} exited with ${child.exitCode ?? child.signalCode}: ${errors.slice(0, 500)}`);
}

/** Runs `work`, then closes every product even if one fails. A failure of the work comes before a failure to close. */
async function closing<T>(opened: Set<Product>, work: () => Promise<T>): Promise<T> {
	const [result] = await Promise.allSettled([work()]);
	const products = [...opened];
	opened.clear();
	const closed = await Promise.allSettled(products.map(async product => product.close?.()));
	if (result.status === "rejected") throw result.reason;
	for (const end of closed) if (end.status === "rejected") throw end.reason;
	return result.value;
}

async function tail(stream: ReadableStream<Uint8Array>, keep: (text: string) => void): Promise<void> {
	const decoder = new TextDecoder();
	let last = "";
	for await (const chunk of stream) {
		last = (last + decoder.decode(chunk, { stream: true })).slice(-600);
		keep(last);
	}
}

/**
 * Drives a compiled product: it reads one step per line and answers each with its state as one JSON line.
 * It has to exit with 0 once its input ends. One that is still running after `closeMs` is killed.
 */
export async function native(binary: string, steps: readonly string[], closeMs = 5_000): Promise<Product> {
	const child = Bun.spawn([binary], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
	const output = child.stdout.getReader();
	const decoder = new TextDecoder();
	let pending = "";
	let state: State = {};
	let errors = "";
	const reported = tail(child.stderr, text => { errors = text; });
	const receive = async (): Promise<boolean> => {
		const { value, done } = await output.read();
		if (!done) pending += decoder.decode(value, { stream: true });
		return !done;
	};
	const end = async (): Promise<string | undefined> => {
		const late = setTimeout(() => child.kill("SIGKILL"), closeMs);
		const rest = (async () => { while (await receive()); })();
		await Promise.allSettled([(async () => child.stdin.end())()]);
		await child.exited;
		clearTimeout(late);
		const drained = Promise.withResolvers<void>();
		const enough = setTimeout(drained.resolve, 250);
		void Promise.allSettled([rest, reported]).then(() => drained.resolve());
		await drained.promise;
		clearTimeout(enough);
		if (child.signalCode || child.exitCode !== 0) return `the product ended with ${child.signalCode ?? child.exitCode}: ${errors.trim().slice(-300)}`;
		return pending ? `the product ended with unexpected output: ${pending.slice(0, 300)}` : undefined;
	};
	let ending: ReturnType<typeof end> | undefined;
	const finish = () => ending ??= end();
	const send = async (step: string) => {
		const answered = await (async () => {
			await child.stdin.write(`${step}\n`);
			await child.stdin.flush();
			while (!pending.includes("\n")) if (!await receive()) return false;
			return true;
		})().catch(() => false);
		if (!answered) throw new Error(`the product stopped at ${step}: ${await finish() ?? "it closed its output"}`);
		const line = pending.indexOf("\n");
		const answer = pending.slice(0, line);
		pending = pending.slice(line + 1);
		state = JSON.parse(answer) as State;
	};
	const product: Product = {
		actions: Object.fromEntries(steps.map(step => [step, () => send(step)])),
		state: () => state,
		async close() {
			const problem = await finish();
			if (problem) throw new Error(problem);
		},
	};
	const starting = new Set([product]);
	return closing(starting, async () => {
		await send("reset");
		starting.clear();
		return product;
	});
}

/** Bundles the product's own modules; `boundary` replaces only the imports it names, and any other missing import is an error. */
export async function bundle(entry: string, work: string, boundary: Readonly<Record<string, string>>, own: Readonly<Record<string, string>> = {}) {
	const built = await Bun.build({
		entrypoints: [entry],
		target: "bun",
		throw: false,
		plugins: [{
			name: "boundary",
			setup(build) {
				build.onResolve({ filter: /.*/ }, ({ path }) => {
					if (Object.hasOwn(boundary, path)) return { path, namespace: "boundary" };
					const file = own[path];
					return file ? { path: file } : undefined;
				});
				build.onLoad({ filter: /.*/, namespace: "boundary" }, ({ path }) => ({ contents: boundary[path] ?? "", loader: "js" }));
			},
		}],
	});
	const [output] = built.outputs;
	if (!built.success || !output) throw new Error(`the product does not load: ${built.logs.map(String).join("; ").slice(0, 400)}`);
	const file = join(work, "product.mjs");
	await Bun.write(file, output);
	return await import(pathToFileURL(file).href) as Record<string, unknown>;
}

async function perform(product: Product, step: string): Promise<void> {
	const action = Object.hasOwn(product.actions, step) ? product.actions[step] : undefined;
	if (!action) throw new Error(`Unknown step: ${step}`);
	await action();
}

export async function run(product: Product, steps: readonly string[]): Promise<State> {
	for (const step of steps) await perform(product, step);
	return product.state();
}

async function check({ dir, load, holds, only, schedules, walks, evidence }: Contract, root: string | undefined, work: string) {
	if (!root || !isAbsolute(root)) throw new Unsupported("pass the absolute path of the product");
	const contract = await Bun.file(join(dir, "contract.json")).json() as { sources: string[]; model: string };
	for (const source of contract.sources) {
		if (!statSync(join(root, source), { throwIfNoEntry: false })?.isFile()) throw new Unsupported(`missing product source: ${source}`);
	}
	const create = await load(root, work);
	const opened = new Set<Product>();
	const open = async () => {
		const product = await create();
		opened.add(product);
		return product;
	};
	let checks = 0;
	let copies = 0;
	const judge = (state: State, path: readonly string[]) => {
		for (const [name, hold] of Object.entries(holds)) {
			if (!hold(state)) throw new Error(`${name} is violated after ${path.join(" -> ") || "the start"}`);
			checks++;
		}
	};
	const moved = new Set<string>();
	const follow = async (steps: Iterable<string>, withModel: boolean) => {
		const product = await create();
		const model = withModel
			? await import(`${pathToFileURL(join(dir, "contract.tla.ts")).href}?copy=${copies++}`) as Record<string, unknown>
			: undefined;
		const path: string[] = [];
		const compare = () => {
			const state = product.state();
			judge(state, path);
			if (!model) return state;
			for (const [name, value] of Object.entries(state)) {
				if (model[name] !== value) {
					throw new Error(`the product has ${name}=${value}, the model ${name}=${String(model[name])} after ${path.join(" -> ") || "the start"}`);
				}
			}
			checks++;
			return state;
		};
		await closing(new Set([product]), async () => {
			let before = JSON.stringify(compare());
			for (const step of steps) {
				path.push(step);
				await perform(product, step);
				if (model) (model[step] as () => void)();
				const after = JSON.stringify(compare());
				if (after !== before) moved.add(step);
				before = after;
			}
		});
	};
	return closing(opened, async () => {
		const traces = tracesFor(contract.model);
		for (const trace of traces) {
			if (!Array.isArray(trace) || !trace.length) throw new Error("a reported counterexample has no steps");
			await follow(trace, false);
		}
		for (const schedule of schedules) await follow(schedule, true);
		const sample = await open();
		const names = only ?? Object.keys(sample.actions);
		let seed = 20261227;
		const pick = () => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return names[Math.floor(seed / 2 ** 32 * names.length)] ?? "";
		};
		for (let walk = 0; walk < walks; walk++) await follow(Array.from({ length: 24 }, pick), true);
		const idle = names.filter(name => !moved.has(name));
		if (idle.length) throw new Error(`no schedule made these actions take effect: ${idle.join(", ")}`);
		return { checks, evidence: `${traces.length} counterexamples replayed; ${await evidence(open)}` };
	});
}

/** Prints one JSON line. Exit 0 only after product checks ran and passed, 1 for a failure, 2 for unsupported. */
export async function runLockstepProbe(contract: Contract): Promise<void> {
	const work = mkdtempSync(join(tmpdir(), "product-probe-"));
	let result: object;
	try {
		result = { status: "passed", ...await check(contract, process.argv[2], work) };
	} catch (error) {
		const status = error instanceof Unsupported ? "unsupported" : "failed";
		process.exitCode = status === "unsupported" ? 2 : 1;
		result = { status, checks: 0, evidence: (error instanceof Error ? error.message : String(error)).slice(0, 600) };
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
	console.log(JSON.stringify(result));
}

export const flushProductTurn = (): Promise<void> => new Promise(done => setImmediate(done));
