#!/usr/bin/env bun
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Fault {
	readonly guard: string;
	readonly file: string;
	readonly from: string;
	readonly to: string;
	readonly breaks: string;
	readonly steps: readonly string[];
}
export interface Verdict { readonly code: number; readonly status: string; readonly evidence: string }

export const productDir = (id: string): string => join(import.meta.dir, "..", id);

export async function runProbe(id: string, args: readonly string[], traces: readonly (readonly string[])[] = []): Promise<Verdict> {
	const model = `formal/products/${id}/contract.tla.ts`;
	const child = Bun.spawn([process.execPath, "--no-install", join(productDir(id), "probe.ts"), ...args], {
		cwd: productDir(id), stdin: "ignore", stdout: "pipe", stderr: "pipe",
		env: { ...process.env, UNIFIED_TLA_TRACES: JSON.stringify(traces.map(steps => ({ model, detail: "", steps }))) },
	});
	const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
	const last = output.trimEnd().split("\n").at(-1);
	if (!last) throw new Error(`the ${id} probe printed no result: ${errors.slice(0, 400)}`);
	return { code, ...JSON.parse(last) as Omit<Verdict, "code"> };
}

/** Weakens one guard at a time in a disposable copy of the mapped sources. The product itself is only read. */
export async function weakened(id: string, root: string): Promise<{ guard: string; caught: boolean; evidence: string }[]> {
	const read = (name: string) => JSON.parse(readFileSync(join(productDir(id), name), "utf8")) as unknown;
	const { sources } = read("contract.json") as { sources: string[] };
	const faults = read("faults.json") as Fault[];
	const copy = mkdtempSync(join(tmpdir(), "weakened-product-"));
	try {
		for (const source of sources) cpSync(join(root, source), join(copy, source));
		const clean = await runProbe(id, [copy], faults.map(({ steps }) => steps));
		const rows = [{ guard: "none", caught: clean.code === 0 && clean.status === "passed", evidence: clean.evidence }];
		for (const { guard, file, from, to, breaks, steps } of faults) {
			const path = join(copy, file);
			const source = readFileSync(path, "utf8");
			if (source.split(from).length !== 2) throw new Error(`${id}: expected exactly one place for "${guard}"`);
			writeFileSync(path, source.replace(from, () => to));
			const { code, status, evidence } = await runProbe(id, [copy], [steps]);
			writeFileSync(path, source);
			rows.push({ guard, caught: code === 1 && status === "failed" && evidence === `${breaks} is violated after ${steps.join(" -> ")}`, evidence });
		}
		return rows;
	} finally {
		rmSync(copy, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const [id = "", root = ""] = process.argv.slice(2);
	const rows = await weakened(id, root);
	for (const row of rows) console.log(JSON.stringify({ product: id, ...row }));
	if (!rows.every(row => row.caught)) process.exitCode = 1;
}
