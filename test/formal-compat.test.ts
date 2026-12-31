import { expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { verify } from "../src/modules/intelligence/unified-tla.ts";
import { isRunnerSource, loadPlan, MANIFEST, REPLAYS, selectedModels } from "../src/modules/intelligence/formal.ts";
import { tracesOf } from "./formal-native.ts";
import { useTempDir } from "./tmp.ts";

setDefaultTimeout(30_000);
const temp = useTempDir("formal-compat-", { real: true });
const root = join(import.meta.dir, "..");
/** The last commit whose loader accepts only a Bun test path; sessions that loaded it keep it until they restart. */
const RELEASED = "6256e20fbd3ca922c41435dcfabafed703355a93";
const git = (...args: string[]) => spawnSync("git", ["--git-dir=.git", "--work-tree=.", ...args], { cwd: root, encoding: "buffer", maxBuffer: 64 << 20 });
const released = git("archive", "--format=tar", RELEASED, "--", "src/modules/intelligence", "src/shared");

test.skipIf(released.status !== 0)("the released loader and this one select the same models from the working manifest", async () => {
	const old = temp();
	expect(spawnSync("tar", ["-xf", "-"], { cwd: old, input: released.stdout }).status).toBe(0);
	const loader = await import(join(old, "src/modules/intelligence/formal.ts")) as { loadPlan: typeof loadPlan; selectedModels: typeof selectedModels };
	const plan = loader.loadPlan(root);
	const before = plan.models;
	const now = loadPlan(root);
	expect([...before.keys()]).toEqual([...now.models.keys()]);
	for (const [model, inputs] of before) expect(now.models.get(model), model).toEqual(expect.arrayContaining([...inputs]));
	const mixed = await verify(plan, { root, check: async () => ({ status: "bounded", detail: "ok" }) });
	expect(mixed?.rows).toHaveLength(before.size);
	expect(mixed?.text).toContain("replay=test/formal-native-ipc.test.ts");
	expect(mixed?.text).not.toContain("undefined");
	const natives = Object.keys(await Bun.file(join(root, REPLAYS)).json());
	expect(natives.length).toBeGreaterThan(0);
	expect(loader.selectedModels(before, [REPLAYS]).sort()).toEqual([...natives].sort());
	expect(selectedModels(now.models, [REPLAYS]).sort()).toEqual([...natives].sort());
	for (const model of natives) expect(now.contracts.get(model)?.replay?.runner, model).not.toBe("bun");
});

test("CI rechecks every model when any checker source changes, and not for other files", () => {
	const sources = ["scripts", "src/modules/intelligence"].flatMap((dir) => readdirSync(join(root, dir)).filter((file) => /^(?:formal|unified-tla)/.test(file)).map((file) => `${dir}/${file}`));
	expect(sources).toContain("src/modules/intelligence/formal-product.ts");
	expect(sources.filter((file) => !isRunnerSource(file))).toEqual([]);
	for (const file of ["README.md", "src/modules/intelligence/profiles.ts", "test/formal.test.ts", "scripts/build-assets.mjs"]) expect(isRunnerSource(file), file).toBe(false);
});

const model = "a.tla.ts";
const cargo = { runner: "cargo", manifest: "Cargo.toml", target: "order", test: "replays" };
function plan(replays: unknown, replay: unknown = "test/a.test.ts") {
	const dir = temp();
	mkdirSync(join(dir, "formal"));
	writeFileSync(join(dir, MANIFEST), JSON.stringify({ [model]: { sources: ["a.ts"], replay }, "b.tla.ts": ["b.ts"] }));
	writeFileSync(join(dir, REPLAYS), JSON.stringify(replays));
	return loadPlan(dir);
}

test("a native replay is validated as strictly beside the manifest, and all its files select the model", () => {
	const { contracts, models } = plan({ [model]: cargo });
	expect(contracts.get(model)?.replay).toEqual(cargo as never);
	expect(models.get(model)).toEqual(["a.ts", "test/a.test.ts", REPLAYS, "Cargo.toml"]);
	for (const bad of [[], { [model]: { ...cargo, command: "sh" } }, { [model]: { ...cargo, manifest: "../Cargo.toml" } }, { [model]: "test/b.test.ts" },
		{ "missing.tla.ts": cargo }, { "b.tla.ts": cargo }, { constructor: cargo }]) expect(() => plan(bad), JSON.stringify(bad)).toThrow();
	expect(() => plan({ [model]: cargo }, cargo), "two typed replays").toThrow("needs a Bun test");
});

test("a trace from a loader without steps is replayed whole or not at all", () => {
	const detail = "Error: x\nState 1: <Initial predicate>\nState 2: <start() line 1, col 1 to line 1, col 2 of module M>";
	expect(tracesOf(model, JSON.stringify([{ model, detail }, { model: "other", detail }]))).toEqual([{ model, detail, steps: ["start"] }]);
	expect(tracesOf(model, JSON.stringify([{ model, detail: "cut", steps: ["a", "b"] }]))[0]?.steps).toEqual(["a", "b"]);
	expect(() => tracesOf(model, JSON.stringify([{ model, detail: detail.padEnd(4000) }]))).toThrow("shortened");
	expect(() => tracesOf(model, JSON.stringify([{ model, detail: "Error" }]))).toThrow("needs its steps");
	expect(tracesOf(model, "[]")).toEqual([]);
});
