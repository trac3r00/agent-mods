import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { contracts, counterexamples, explore, names, rows, source, transitions } from "../formal/wave2/explore.ts";
import { checkModel } from "../src/modules/intelligence/formal.ts";
import { useTempDir } from "./tmp.ts";

const native = test.skipIf(!process.env.WAVE2_NATIVE);
const temp = useTempDir("wave2-native-");
const home = join(import.meta.dir, "../formal/wave2");
const minutes = 60_000;

const checks = names.flatMap(name => [{ name, fault: undefined, breaks: "" },
	...Object.entries(contracts[name].faults).map(([fault, { breaks }]) => ({ name, fault, breaks }))]);

native.each(checks)("TLC and the replay explorer agree on $name $fault", async ({ name, fault, breaks }) => {
	const root = temp();
	const text = source(name, fault);
	writeFileSync(join(root, "model.tla.ts"), text);
	const result = await checkModel("model.tla.ts", { root });
	const { distinct, violation } = explore(text);
	expect(result.status, result.detail).toBe(violation ? "violation" : "bounded");
	expect(result.detail).toContain(violation ? `Invariant ${breaks} is violated.` : ` ${distinct} distinct states found`);
}, minutes);

async function run(cwd: string, command: string[], engine: "rust" | "swift") {
	const cases = [...counterexamples(), ...transitions()];
	const file = join(temp(), "cases.tsv");
	writeFileSync(file, rows(cases));
	const child = Bun.spawn(command, {
		cwd: join(home, cwd), stdout: "pipe", stderr: "pipe", timeout: 5 * minutes, env: { ...process.env, WAVE2_CASES: file },
	});
	const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	expect(code, `${out}\n${err}`.slice(-4000)).toBe(0);
	for (const name of names) {
		if (!(contracts[name].engines as readonly string[]).includes(engine)) continue;
		expect(out).toContain(`${name}: ${cases.filter(({ model }) => model === name).length} cases`);
	}
}

native("Tokio code reaches the model's state after every transition", () =>
	run("rust", ["cargo", "test", "--offline", "--locked", "-j1", "--", "--nocapture"], "rust"), 6 * minutes);

native.skipIf(process.platform !== "darwin")("Swift code reaches the model's state after every transition", () =>
	run("swift", ["swift", "test", "--jobs", "1"], "swift"), 6 * minutes);
