import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { contracts, counterexamples, explore, names, replayModelActions, rows, source } from "../formal/wave2/explore.ts";

test.each(names)("%s keeps every property in all reachable states", name => {
	expect(explore(source(name)).violation).toBeUndefined();
});

const weakened = names.flatMap(name => Object.entries(contracts[name].faults).map(([fault, { breaks }]) => ({ name, fault, breaks })));

test.each(weakened)("$name without its $fault guard breaks $breaks, and the guard stops the same schedule", ({ name, fault, breaks }) => {
	const { violation } = explore(source(name, fault));
	expect(violation?.broken).toEqual([breaks]);
	expect(replayModelActions(name, violation?.actions ?? []).broken).toEqual([]);
});

test("native tests replay the counterexamples of the current models", () => {
	const saved = readFileSync(join(import.meta.dir, "../formal/wave2/counterexamples.tsv"), "utf8");
	expect(saved).toBe(rows(counterexamples()));
});
