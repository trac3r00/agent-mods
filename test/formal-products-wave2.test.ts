import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Fault, removeGuard } from "../formal/products/church-transcribe/fault.ts";
import { faults as transcribe } from "../formal/products/church-transcribe/faults.ts";
import { casesFor, judge, readContract, shareRuns } from "../formal/products/church-transcribe/harness.ts";
import { faults as presenter } from "../formal/products/OpenPresenter/faults.ts";
import { faults as x32 } from "../formal/products/OpenX32/faults.ts";
import { faults as wispr } from "../formal/products/open-wispr/faults.ts";
import { faults as cua } from "../formal/products/opencua-browser/faults.ts";
import { faults as usage } from "../formal/products/openusage/faults.ts";
import { explore } from "../formal/wave2/explore.ts";
import { checkModel } from "../src/modules/intelligence/formal.ts";
import { useTempDir } from "./tmp.ts";

const faults: Readonly<Record<string, readonly Fault[]>> = {
	"church-transcribe": transcribe, "opencua-browser": cua, openusage: usage, "open-wispr": wispr, OpenX32: x32, OpenPresenter: presenter,
};
const ids = Object.keys(faults);
const guards = Object.entries(faults).flatMap(([id, list]) => list.map(fault => ({ id, name: fault.name, fault })));
const home = join(import.meta.dir, "../formal/products");
const modelOf = (id: string) => readFileSync(join(home, id, "contract.tla.ts"), "utf8");
const temp = useTempDir("products-wave2-");

test.each(ids)("the %s contract keeps its properties and names its own model", id => {
	expect(explore(modelOf(id)).violation).toBeUndefined();
	const contract = readContract(join(home, id));
	expect(Object.keys(contract).sort()).toEqual(["model", "property", "sources"]);
	expect(contract.model).toBe(`formal/products/${id}/contract.tla.ts`);
});

test.each(guards)("the $id model breaks without its guard against $name", ({ id, fault }) => {
	expect(explore(removeGuard(modelOf(id), fault.model)).violation?.broken).toContain(fault.breaks);
});

const dir = join(home, "OpenX32");
const model = readContract(dir).model;
const traced = (rows: unknown) => casesFor(dir, ["shown"], x32, JSON.stringify(rows));

test("a counterexample is replayed last and never carries the model's own answer", () => {
	const steps = ["pressIsLost", "waitResendArrives"];
	expect(traced([{ model, steps, detail: "" }]).at(-1)).toEqual({ actions: steps });
});

test.each([
	{ rows: [{ model, steps: ["explode"] }], reason: "unknown step explode" },
	{ rows: [{ model, steps: [] }], reason: "trace has no steps" },
	{ rows: [{ model: "formal/other.tla.ts", steps: ["pressIsLost"] }], reason: "trace is for formal/other.tla.ts" },
	{ rows: {}, reason: "must be an array" },
])("a trace is refused: $reason", ({ rows, reason }) => {
	expect(() => traced(rows)).toThrow(reason);
});

test("silence, a broken property or a different state is never a pass", () => {
	const cases = [{ actions: ["a"], expect: "x=1" }, { actions: ["b"] }];
	const good = { state: "x=1", broken: [] };
	expect(() => judge(cases, [good, good])).not.toThrow();
	expect(() => judge([], [])).toThrow("0 of 0");
	expect(() => judge(cases, [good])).toThrow("1 of 2");
	expect(() => judge(cases, [good, { state: "x=1", broken: ["Safe"] }])).toThrow("Safe is broken after b");
	expect(() => judge(cases, [{ state: "x=2", broken: [] }, good])).toThrow("expected x=1, saw x=2");
});

test("schedules that begin another one share its run without hiding a failure on the way", async () => {
	const cases = [["a"], ["b"], ["a", "b"], ["a", "b", "c"], ["ab"], ["b"]].map(actions => ({ actions }));
	const ran: string[] = [];
	const seen = await shareRuns(cases, async schedules => schedules.flatMap(({ actions }) => {
		ran.push(actions.join(","));
		return actions.map((action, step) => ({ state: actions.slice(0, step + 1).join(), broken: action === "b" && step ? ["Safe"] : [] }));
	}));
	expect(ran.sort()).toEqual(["a,b,c", "ab", "b"]);
	expect(seen.map(({ state }) => state)).toEqual(cases.map(({ actions }) => actions.join()));
	expect(seen.map(({ broken }) => broken)).toEqual([[], [], ["Safe"], ["Safe"], [], []]);
	await expect(shareRuns(cases, async () => [])).rejects.toThrow("0 of 5 steps");
});

async function probe(id: string, args: readonly string[]) {
	const TMPDIR = temp();
	const child = Bun.spawn([process.execPath, "--no-install", join(home, id, "probe.ts"), ...args], {
		stdout: "pipe", stderr: "pipe", env: { ...process.env, TMPDIR, UNIFIED_TLA_TRACES: "[]" },
	});
	const [out, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
	const verdict = JSON.parse(out.trimEnd().split("\n").at(-1) ?? "") as { status: string; checks?: number; reason?: string };
	return { ...verdict, code, left: readdirSync(TMPDIR) };
}

test.each(ids)("the %s probe refuses a missing root and a folder that is not the product", async id => {
	expect(await probe(id, [])).toMatchObject({ status: "failed", code: 1, left: [] });
	expect(await probe(id, ["relative/root"])).toMatchObject({ status: "failed", code: 1, left: [] });
	expect(await probe(id, [temp()])).toMatchObject({ status: "unsupported", code: 2, left: [] });
});

const products = process.env.WAVE2_PRODUCTS;
const withProducts = test.skipIf(!products);
const minute = 60_000;

withProducts.each(ids)("TLC agrees with the explorer on %s", async id => {
	const checked = async (text: string) => {
		const root = temp();
		writeFileSync(join(root, "contract.tla.ts"), text);
		return checkModel("contract.tla.ts", { root });
	};
	const intact = await checked(modelOf(id));
	expect(intact.status, intact.detail).toBe("bounded");
	expect(intact.detail).toContain(` ${explore(modelOf(id)).distinct} distinct states found`);
	for (const { model: guard, breaks } of faults[id] ?? []) {
		expect((await checked(removeGuard(modelOf(id), guard))).detail).toContain(`Invariant ${breaks} is violated.`);
	}
}, minute);

withProducts.each(ids)("the real %s code passes its probe", async id => {
	const verdict = await probe(id, [join(products ?? "", id)]);
	expect(verdict, verdict.reason).toMatchObject({ status: "passed", code: 0, left: [] });
	expect(verdict.checks).toBeGreaterThan(explore(modelOf(id)).edges.length);
}, minute);

withProducts.each(guards)("the $id probe fails on a copy of the product with $name", async ({ id, fault }) => {
	const root = temp();
	for (const source of readContract(join(home, id)).sources) {
		const text = readFileSync(join(products ?? "", id, source), "utf8");
		mkdirSync(dirname(join(root, source)), { recursive: true });
		writeFileSync(join(root, source), source === fault.product.file ? removeGuard(text, fault.product) : text);
	}
	const verdict = await probe(id, [root]);
	expect(verdict).toMatchObject({ status: "failed", code: 1, left: [] });
	expect(verdict.reason).toContain(fault.crashes ? "SIGTRAP" : `${fault.breaks}`);
}, minute);
