import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkModel } from "../../src/modules/intelligence/formal.ts";
import { installation } from "../../src/modules/intelligence/formal-tools.ts";
import { traceSteps } from "../../src/modules/intelligence/formal-trace.ts";

type Value = string | number | boolean;
export type State = Record<string, Value>;
export interface Fixture {
	readonly actions: Readonly<Record<string, (flag: boolean) => void | Promise<void>>>;
	state(): State;
}
export interface Weakening<Guard extends string> {
	readonly guard: Guard;
	readonly from: string;
	readonly to: string;
	readonly breaks: string;
	readonly schedule: readonly string[];
	readonly harm: State;
}
interface Contract<Guard extends string> {
	readonly model: string;
	readonly observe: (model: State) => State;
	readonly fixture: (missing?: Guard) => Fixture;
	readonly weakenings: readonly Weakening<Guard>[];
}
interface Model {
	readonly call: Readonly<Record<string, (flag: boolean) => unknown>>;
	state(): State;
}

const checker = process.env.OMO_TLA_BIN ?? installation("tla-ts").entry;
export const checkerTest = test.skipIf(!existsSync(checker));

export function weaken(source: string, { from, to, breaks }: Pick<Weakening<string>, "from" | "to" | "breaks">): string {
	if (source.split(from).length !== 2) throw new Error(`Expected exactly one guard: ${from}`);
	return source.replace(from, () => to)
		.replace(/^export function (\w+)\(\): boolean \{\n[\s\S]*?^\}\n/gm, (whole, name) => name === breaks ? whole : "");
}

const compiler = new Bun.Transpiler({ loader: "ts" });
function compile(source: string): () => Model {
	const functions = [...source.matchAll(/^export function (\w+)/gm)].map(([, name]) => name);
	const variables = [...source.matchAll(/^let (\w+)/gm)].map(([, name]) => name);
	const body = compiler.transformSync(source).replace(/^export \{[^}]*\};?$/gm, "").replace(/^export /gm, "");
	return new Function(`${body}\nreturn { call: { ${functions.join(", ")} }, state: () => ({ ${variables.join(", ")} }) };`) as () => Model;
}

async function apply(step: string, model: Model, fixture: Fixture): Promise<void> {
	const [, name = "", argument] = /^(\w+)(?:\((TRUE|FALSE)\))?$/.exec(step) ?? [];
	const action = fixture.actions[name];
	const transition = model.call[name];
	if (!action || !transition) throw new Error(`Unknown step: ${step}`);
	transition(argument === "TRUE");
	await action(argument === "TRUE");
}

export async function checkText(source: string) {
	const root = mkdtempSync(join(tmpdir(), "wave3-"));
	try {
		writeFileSync(join(root, "contract.tla.ts"), source);
		return await checkModel("contract.tla.ts", { root });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

export async function flush(): Promise<void> {
	for (let turn = 0; turn < 12; turn++) await Promise.resolve();
}

export function contractTests<Guard extends string>({ model: file, observe, fixture, weakenings }: Contract<Guard>): void {
	const source = readFileSync(join(import.meta.dir, "../..", file), "utf8");
	const create = compile(source);

	async function run(steps: readonly string[], weakening?: Weakening<Guard>) {
		const model = weakening ? compile(weaken(source, weakening))() : create();
		const real = fixture(weakening?.guard);
		for (const [index, step] of steps.entries()) {
			await apply(step, model, real);
			expect(real.state(), steps.slice(0, index + 1).join(" -> ")).toEqual(observe(model.state()));
		}
		return { state: real.state(), holds: (property: string) => model.call[property]?.(false) };
	}

	const traces = (JSON.parse(process.env.UNIFIED_TLA_TRACES ?? "[]") as { model: string; detail: string; steps?: string[] }[])
		.filter(trace => trace.model === file);
	test.each(traces.map(({ detail, steps }) => steps ?? traceSteps(detail)))("replays the reported counterexample %#", async (...steps) => {
		expect(steps.length).toBeGreaterThan(0);
		await run(steps);
	});

	test("the fixture follows the model through 3000 fixed random schedules", async () => {
		const names = Object.keys(fixture().actions);
		const moved = new Set<string>();
		let seed = 20261226;
		const pick = (limit: number) => {
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			return Math.floor(seed / 2 ** 32 * limit);
		};
		for (let walk = 0; walk < 3000; walk++) {
			const model = create();
			const real = fixture();
			const steps: string[] = [];
			for (let length = 0; length < 40; length++) {
				const name = names[pick(names.length)] ?? "";
				const step = pick(2) ? `${name}(TRUE)` : name;
				const before = JSON.stringify(model.state());
				steps.push(step);
				await apply(step, model, real);
				if (JSON.stringify(model.state()) !== before) moved.add(name);
				expect(real.state(), steps.join(" -> ")).toEqual(observe(model.state()));
			}
		}
		expect([...moved].sort()).toEqual([...names].sort());
	});

	test.each([...weakenings])("without $guard the schedule breaks $breaks; with it the same schedule is safe", async weakening => {
		const broken = await run(weakening.schedule, weakening);
		expect(broken.state).toMatchObject(weakening.harm);
		expect(broken.holds(weakening.breaks)).toBe(false);
		const safe = await run(weakening.schedule);
		expect(safe.state).not.toMatchObject(weakening.harm);
		expect(safe.holds(weakening.breaks)).toBe(true);
	});

	checkerTest("TLA-ts passes the contract within its bounds", async () => {
		expect(await checkModel(file, { root: join(import.meta.dir, "../..") })).toMatchObject({ status: "bounded" });
	});

	checkerTest.each([...weakenings])("TLA-ts finds the missing $guard and its trace replays", async weakening => {
		const result = await checkText(weaken(source, weakening));
		expect(result.status, result.detail).toBe("violation");
		const steps = result.steps ?? [];
		expect(steps.length).toBeGreaterThan(0);
		expect((await run(steps, weakening)).holds(weakening.breaks)).toBe(false);
		expect((await run(steps)).holds(weakening.breaks)).toBe(true);
	});
}
